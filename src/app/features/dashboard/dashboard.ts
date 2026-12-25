import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { of, switchMap } from 'rxjs';
import { StaffCheckinCard } from '../../shared/staff-checkin-card';
import { environment } from '../../../environments/environment';
import { DashboardSummary, LeaveRequest, StudentFees } from '../../core/models/models';
import { MockDb } from '../../core/mock/mock-db';
import { LabelService } from '../../core/labels';
import { AuthService } from '../../core/services/auth.service';
import { CentreService } from '../../core/services/centre.service';
import { DashboardService } from '../../core/services/dashboard.service';
import { FeeService } from '../../core/services/fee.service';
import { StaffAttendanceService } from '../../core/services/staff-attendance.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { initials, isoDate, monthName, niceDate, rupees, shortAmount } from '../../shared/format';
import { groupTone, shortGroupName } from '../../shared/group-color';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';
import { I18nService, TPipe } from '../../core/i18n/i18n.service';
import { Room, SchoolScene, skyAt } from './school-scene';

/** "16:00" -> "4:00 PM" */
function clock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${(h ?? 0) % 12 || 12}:${String(m ?? 0).padStart(2, '0')} ${(h ?? 0) < 12 ? 'AM' : 'PM'}`;
}

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, Icon, TPipe, StaffCheckinCard, SchoolScene],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard.html',
  styleUrls: ['./dashboard.scss', './dashboard-banner.scss'],
})
export class Dashboard {
  private readonly dashboard = inject(DashboardService);
  private readonly fees = inject(FeeService);
  private readonly toast = inject(ToastService);
  private readonly mock = inject(MockDb);
  private readonly staffAtt = inject(StaffAttendanceService);
  private readonly i18n = inject(I18nService);
  private readonly router = inject(Router);
  protected readonly centre = inject(CentreService);
  protected readonly auth = inject(AuthService);
  protected readonly labels = inject(LabelService);

  protected readonly data = signal<DashboardSummary | null>(null);
  protected readonly reminding = signal(false);
  protected readonly isDemo = environment.useMock;
  protected readonly rupees = rupees;
  protected readonly initials = initials;
  protected readonly monthName = monthName;

  /** Moves on every half minute, so the greeting, the clock and the sky stay right on a screen left open. */
  protected readonly now = signal(new Date());
  protected readonly night = computed(() => skyAt(this.now()) === 'night');
  protected readonly greeting = computed(() => {
    const h = this.now().getHours();
    return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  });

  protected readonly setupDone = computed(() => {
    const d = this.data();
    return !!d && d.studentCount > 0 && d.feesConfigured;
  });

  protected readonly collectedPct = computed(() => {
    const d = this.data();
    return d && d.expected ? Math.round((d.collected / d.expected) * 100) : 0;
  });

  protected readonly today = computed(() =>
    this.now().toLocaleDateString(this.i18n.lang() === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'long', day: 'numeric', month: 'long' }),
  );

  protected readonly ins = computed(() => this.data()?.insights ?? null);

  /** Pending staff leave requests (school owners only). */
  private readonly leaves = signal<LeaveRequest[]>([]);
  protected readonly failed = signal(false);
  protected readonly firstName = computed(() => (this.auth.user()?.name ?? '').trim().split(/\s+/)[0] ?? '');

  /** Bars for the 6-month chart: height against the biggest month, fill = how much of that month came in. */
  protected readonly trend = computed(() => {
    const all = this.ins()?.trend ?? [];
    // Leave out the months before this centre started, so there are no blank bars.
    const t = all.slice(Math.max(0, all.findIndex((m) => m.billed > 0 || m.collected > 0)));
    const max = Math.max(1, ...t.map((m) => Math.max(m.billed, m.collected)));
    return t.map((m) => {
      const top = Math.max(m.billed, m.collected);
      return {
        key: m.month,
        label: new Date(m.month + '-01T00:00:00').toLocaleString('en-IN', { month: 'short' }),
        value: m.collected ? shortAmount(m.collected) : '–',
        height: Math.round((top / max) * 100),
        fill: top ? Math.round((m.collected / top) * 100) : 0,
        title: `${rupees(m.collected)} of ${rupees(m.billed)}`,
      };
    });
  });

  // ---------- Classes ----------

  /** Big schools: show this many cards first. */
  protected readonly classLimit = 12;
  protected readonly allClasses = signal(false);
  private readonly groupIds = computed(() => {
    const i = this.ins();
    return [...new Set([...(i?.classesToday ?? []), ...(i?.batches ?? [])].map((x) => x.batchId))];
  });

  /** Today's classes with attendance and this month's fees. */
  protected readonly classCards = computed(() => {
    const i = this.ins();
    if (!i) return [];
    const fees = new Map(i.batches.map((b) => [b.batchId, b]));
    const open = new Set(this.openRegisters().map((c) => c.batchId));
    return i.classesToday.map((c) => {
      const f = fees.get(c.batchId);
      return {
        ...c,
        short: shortGroupName(c.name),
        waiting: open.has(c.batchId),
        sub: [c.startTime ? clock(c.startTime) : '', c.teacher ?? ''].filter(Boolean).join(' · '),
        tone: this.toneOf(c.batchId),
        feePct: f?.billed ? Math.min(100, Math.round((f.collected / f.billed) * 100)) : null,
      };
    });
  });

  /** Classes that have started (an evening batch isn't "missing" in the morning) and have no register yet. */
  private readonly openRegisters = computed(() => {
    const now = this.now().toTimeString().slice(0, 5);
    return (this.ins()?.classesToday ?? []).filter((c) => c.present === null && c.students > 0 && (!c.startTime || c.startTime.slice(0, 5) <= now));
  });

  // ---------- The school drawing ----------

  /** One window per class. More than 24 classes in a school: one window per standard, lit when all its sections are marked. */
  protected readonly rooms = computed<Room[]>(() => {
    const i = this.ins();
    if (!i) return [];
    const open = new Set(this.openRegisters().map((c) => c.batchId));
    const rooms: Room[] = i.classesToday
      .filter((c) => c.students > 0)
      .map((c) => ({ id: c.batchId, name: shortGroupName(c.name), state: c.present !== null ? 'marked' : open.has(c.batchId) ? 'open' : 'later' }));
    if (rooms.length === 0) return i.batches.slice(0, 24).map((b) => ({ id: b.batchId, name: shortGroupName(b.name), state: 'off' }));
    if (rooms.length <= 24) return rooms;
    const groups = new Map<string, Room>();
    const rank = { open: 0, later: 1, marked: 2, off: 3 };
    for (const r of rooms) {
      const name = /^(\d+)[A-Z]$/.exec(r.name)?.[1] ?? r.name.split(' · ')[0]!;
      const g = groups.get(name);
      if (!g || rank[r.state] < rank[g.state]) groups.set(name, { ...r, name });
    }
    return [...groups.values()].slice(0, 24);
  });

  /** "110 of 120 present so far. 2 registers are still to be marked." */
  protected readonly dayLine = computed(() => {
    const d = this.data();
    const classes = (this.ins()?.classesToday ?? []).filter((c) => c.students > 0);
    const t = (k: string, p?: Record<string, string | number>) => this.i18n.t(k, p);
    if (!d || !this.ins()) return '';
    if (classes.length === 0) return t('No classes today.');
    const open = this.openRegisters().length;
    const marked = classes.filter((c) => c.present !== null).length;
    const waiting = classes.length - marked - open;
    const left = open === 1 ? t('1 register is still to be marked.') : open > 1 ? t('{n} registers are still to be marked.', { n: open }) : '';
    if (marked === 0) {
      if (left) return left;
      const first = classes.map((c) => c.startTime ?? '').sort()[0];
      return first ? t('The first class starts at {time}.', { time: clock(first) }) : '';
    }
    const here = t('{a} of {b} students are present.', { a: d.presentToday, b: d.markedToday });
    return `${here} ${left || (waiting > 0 ? '' : t('All registers are marked.'))}`.trim();
  });

  /** The yellow button on the banner: the registers still open, by name when there are one or two. */
  protected readonly markButton = computed(() => {
    const open = this.openRegisters();
    if (open.length === 0) return null;
    const names = open.map((c) => shortGroupName(c.name));
    const text = names.length <= 2 && names.every((n) => n.length <= 4) ? this.i18n.t('Mark {names}', { names: names.join(', ') }) : this.i18n.t('Mark attendance');
    return { text, batch: open[0]!.batchId };
  });

  protected openRoom(batchId: string): void {
    this.router.navigate(['/attendance'], { queryParams: { batch: batchId } });
  }

  protected readonly visibleClasses = computed(() =>
    this.allClasses() ? this.classCards() : this.classCards().slice(0, this.classLimit),
  );

  protected toneOf(batchId: string): string {
    return groupTone(this.groupIds(), batchId);
  }

  // ---------- To do today ----------

  protected readonly todos = computed(() => {
    const i = this.ins();
    const t = (k: string, p?: Record<string, string | number>) => this.i18n.t(k, p);
    const list: { key: string; title: string; sub: string; action: string; link: string; query?: Record<string, string> }[] = [];
    if (!i) return list;

    if (i.overdueCount > 0)
      list.push({
        key: 'late',
        title: i.overdueCount === 1 ? t('1 student is late with fees') : t('{n} students are late with fees', { n: i.overdueCount }),
        sub: t('{amount} overdue', { amount: rupees(i.overdue) }),
        action: 'See list',
        link: '/fees',
      });

    const open = this.openRegisters();
    if (open.length > 0)
      list.push({
        key: 'registers',
        title: open.length === 1 ? t('1 register is not marked') : t('{n} registers are not marked', { n: open.length }),
        sub: open.slice(0, 2).map((c) => c.name).join(', ') + (open.length > 2 ? ` +${open.length - 2}` : ''),
        action: 'Mark now',
        link: '/attendance',
        query: { batch: open[0]!.batchId },
      });

    const leaves = this.leaves();
    if (leaves.length > 0) {
      const l = leaves[0]!;
      list.push({
        key: 'leave',
        title: leaves.length === 1 ? t('{name} asked for leave', { name: l.name }) : t('{n} leave requests', { n: leaves.length }),
        sub: leaves.length === 1 ? niceDate(l.from) + (l.to !== l.from ? ` – ${niceDate(l.to)}` : '') : leaves.slice(0, 2).map((x) => x.name).join(', '),
        action: 'Review',
        link: '/staff-attendance/leaves',
      });
    }
    return list;
  });

  protected paymentTime(p: { paidOn: string; at: string | null }): string {
    if (p.paidOn === isoDate() && p.at) {
      return new Date(p.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    }
    return new Date(p.paidOn + 'T00:00:00').toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
    });
  }

  constructor() {
    this.load();
    // Keep a screen that stays open up to date: windows light up as teachers save their registers.
    let ticks = 0;
    const timer = setInterval(() => {
      this.now.set(new Date());
      if (++ticks % 6 === 0) this.refresh();
    }, 30_000);
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      this.now.set(new Date());
      this.refresh();
    };
    document.addEventListener('visibilitychange', back);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    });
    // Leave requests are a school feature; the status says whether this plan has it.
    if (this.auth.isOwner())
      this.staffAtt
        .status()
        .pipe(switchMap((a) => (a.enabled ? this.staffAtt.leaves() : of([]))))
        .subscribe({ next: (l) => this.leaves.set(l.filter((x) => x.status === 'Pending')), error: () => undefined });
  }

  protected remindAll(): void {
    this.reminding.set(true);
    this.fees.remindAll().subscribe({
      error: (e) => {
        // e.g. "Your free trial's 500 WhatsApp messages are used up. Choose a plan to keep sending messages."
        this.reminding.set(false);
        this.toast.error(errorMessage(e), 7000);
      },
      next: (r) => {
        this.reminding.set(false);
        // WhatsApp messages ran out part-way (free trial total or monthly limit): say how many weren't sent.
        if (r.notSent) this.toast.show(`${r.sent} reminders queued, ${r.notSent} not sent. ${r.message ?? ''}`, 7000);
        else this.toast.show(`${r.sent} reminders queued on WhatsApp`);
        this.centre.load().subscribe();
      },
    });
  }

  protected remind(row: StudentFees): void {
    this.fees.remind([row.studentId]).subscribe({
      next: () => this.toast.show(`Reminder sent to ${row.studentName}'s parent`),
      error: (e) => this.toast.error(errorMessage(e), 7000),
    });
  }

  /** Demo mode only: fill the account with sample students, fees and payments. */
  protected loadSample(): void {
    this.mock.seedSample();
    this.toast.show('Sample data added');
    this.load();
  }

  /** Quiet update every 3 minutes and on coming back to the tab. If it fails, what is on screen stays. */
  private refresh(): void {
    if (!this.data() || document.visibilityState !== 'visible' || !this.auth.isLoggedIn()) return;
    this.dashboard.summary().subscribe({ next: (d) => this.data.set(d), error: () => undefined });
  }

  protected load(): void {
    this.failed.set(false);
    this.dashboard.summary().subscribe({ next: (d) => this.data.set(d), error: () => this.failed.set(true) });
  }
}
