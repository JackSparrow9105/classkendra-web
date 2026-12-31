import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MessageLog, MessageStatus, MessageSummary, MessageType } from '../../core/models/models';
import { MessageService } from '../../core/services/message.service';
import { AuthService } from '../../core/services/auth.service';
import { CentreService } from '../../core/services/centre.service';
import { Icon, IconName } from '../../shared/icon';
import { ToastService } from '../../shared/toast';

@Component({
  selector: 'app-messages',
  imports: [FormsModule, RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './messages.html',
  styleUrl: './messages.scss',
})
export class Messages {
  private readonly messages = inject(MessageService);
  private readonly toast = inject(ToastService);
  protected readonly centre = inject(CentreService);
  protected readonly auth = inject(AuthService);

  /**
   * WhatsApp allowance shown above the list: always on the free trial (500 for the whole trial),
   * on a plan only once 80% of the month's messages are used.
   */
  protected readonly usage = computed(() => {
    const c = this.centre.centre();
    if (!c || !c.messageLimit) return null;
    const trial = c.plan === 'Trial';
    const usedUp = c.messagesUsed >= c.messageLimit;
    if (!trial && c.messagesUsed < c.messageLimit * 0.8) return null;
    return { trial, used: c.messagesUsed, limit: c.messageLimit, usedUp };
  });

  /** Optional ?studentId= to show one family's messages (linked from the student page). */
  readonly studentId = input<string>();

  protected readonly types: { id: MessageType | ''; label: string }[] = [
    { id: '', label: 'All' },
    { id: 'FeeReminder', label: 'Fee reminders' },
    { id: 'AbsentAlert', label: 'Absent alerts' },
    { id: 'ChildArrived', label: 'Arrived' },
    { id: 'Receipt', label: 'Receipts' },
    { id: 'Admission', label: 'Admissions' },
    { id: 'StaffInvite', label: 'Staff invites' },
  ];
  protected readonly statuses: MessageStatus[] = ['Queued', 'Sent', 'Delivered', 'Read', 'Failed'];
  protected readonly typeIcon: Record<MessageType, IconName> = {
    FeeReminder: 'wallet',
    AbsentAlert: 'calendar-check',
    Receipt: 'file',
    StaffInvite: 'user-plus',
    Admission: 'cap',
    LeaveRequest: 'calendar-check',
    LeaveAnswer: 'calendar-check',
    ChildArrived: 'check',
  };

  protected readonly type = signal<MessageType | ''>('');
  protected readonly status = signal<MessageStatus | ''>('');
  protected readonly search = signal('');
  protected readonly rows = signal<MessageLog[]>([]);
  protected readonly summary = signal<MessageSummary | null>(null);
  protected readonly loaded = signal(false);
  /** Messages matching the filters, and how many of the newest ones are shown ("Show more" adds 50, up to 200). */
  protected readonly total = signal(0);
  protected readonly limit = signal(50);
  protected readonly hasMore = computed(() => this.rows().length < this.total() && this.limit() < 200);

  protected readonly deliveredPct = computed(() => {
    const s = this.summary();
    if (!s || !s.total) return null;
    const done = s.byStatus.Delivered + s.byStatus.Read;
    const settled = done + s.byStatus.Failed;
    return settled ? Math.round((done / settled) * 100) : null;
  });

  private searchTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.centre.load().subscribe();
    effect(() => {
      this.studentId();
      this.load();
    });
    // Delivery updates arrive over time (provider webhook), so refresh while the page is on screen.
    // Not in a background tab: every refresh keeps the API and the database awake.
    const refresh = () => {
      if (document.visibilityState === 'visible') this.load();
    };
    const timer = setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    });
  }

  protected more(): void {
    this.limit.update((n) => Math.min(200, n + 50));
    this.load();
  }

  protected setType(t: MessageType | ''): void {
    this.type.set(t);
    this.limit.set(50);
    this.load();
  }

  protected setStatus(s: MessageStatus | ''): void {
    this.status.set(s);
    this.limit.set(50);
    this.load();
  }

  protected onSearch(v: string): void {
    this.search.set(v);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.limit.set(50);
      this.load();
    }, 300);
  }

  protected retry(m: MessageLog): void {
    this.messages.retry(m.id).subscribe(() => {
      this.toast.show('Message queued again');
      this.load();
    });
  }

  protected badgeClass(s: MessageStatus): string {
    return s === 'Failed' ? 'warn' : s === 'Read' || s === 'Delivered' ? 'ok' : '';
  }

  protected when(iso: string): string {
    const d = new Date(iso);
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    return sameDay ? time : `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${time}`;
  }

  private load(): void {
    this.messages
      .page({ type: this.type(), status: this.status(), search: this.search(), studentId: this.studentId() }, this.limit())
      .subscribe((res) => {
        this.rows.set(res.items);
        this.total.set(res.total);
        this.loaded.set(true);
      });
    this.messages.summary().subscribe((s) => this.summary.set(s));
  }
}
