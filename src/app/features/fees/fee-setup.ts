import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { Batch, FeeFrequency, FeeHead, FeeSettings, LateFeeType, SiblingDiscountType } from '../../core/models/models';
import { FREQUENCY_LABELS } from '../../core/fees/schedule';
import { LabelService } from '../../core/labels';
import { BatchService } from '../../core/services/batch.service';
import { CentreService } from '../../core/services/centre.service';
import { FeeService } from '../../core/services/fee.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { monthKey, monthName, rupees } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';
import { TransportSettings } from './transport-settings';

type ReminderKey = 'remindBefore' | 'remindOnDue' | 'remindAfter';

/** A row of amount inputs: one per coaching batch, or one per school class (shared by its sections). */
interface AmountGroup {
  key: string;
  label: string;
  batchIds: string[];
}

/** Editable copy of a fee head. Amounts are strings so fields can be empty while typing. */
interface HeadDraft {
  key: string;
  id: string;
  name: string;
  frequency: FeeFrequency;
  optional: boolean;
  sameForAll: boolean;
  amount: string;
  amounts: Record<string, string>;
  /** The admission fee (one-time, new admissions only), shown in its own card. */
  admission: boolean;
  /** Schools: the transport fee (always opted-in and monthly; priced by the transport settings). */
  transport: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

@Component({
  selector: 'app-fee-setup',
  imports: [FormsModule, RouterLink, Icon, NgTemplateOutlet, TransportSettings],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './fee-setup.html',
  styleUrl: './fees.scss',
})
export class FeeSetup {
  private readonly batchService = inject(BatchService);
  private readonly fees = inject(FeeService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  protected readonly centre = inject(CentreService);
  protected readonly labels = inject(LabelService);

  protected readonly frequencies = Object.entries(FREQUENCY_LABELS) as [FeeFrequency, string][];
  protected readonly months = MONTHS.map((name, i) => ({ value: i + 1, name }));
  protected readonly dueDays = Array.from({ length: 28 }, (_, i) => i + 1);
  protected readonly reminderRules: { key: ReminderKey; label: string }[] = [
    { key: 'remindBefore', label: '3 days before the due date' },
    { key: 'remindOnDue', label: 'On the due date' },
    { key: 'remindAfter', label: 'Every 3 days until paid' },
  ];

  protected readonly batches = signal<Batch[]>([]);
  protected readonly heads = signal<HeadDraft[]>([]);
  protected readonly settings = signal<FeeSettings>({
    dueDay: 5, sessionStartMonth: 4, remindBefore: true, remindOnDue: true, remindAfter: true,
  });
  /** Regular fees (cards with name/frequency) and the admission fee (Yes/No card). */
  protected readonly regularHeads = computed(() => this.heads().filter((h) => !h.admission));
  protected readonly admissionDraft = computed(() => this.heads().find((h) => h.admission) ?? null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly loaded = signal(false);

  protected readonly groups = computed<AmountGroup[]>(() => {
    const list = this.batches();
    if (!this.labels.isSchool()) return list.map((b) => ({ key: b.id, label: b.name, batchIds: [b.id] }));
    const byClass = new Map<string, AmountGroup>();
    for (const b of list) {
      const cls = b.className ?? b.name;
      const label = /^\d+$/.test(cls) ? `Class ${cls}` : cls;
      const g = byClass.get(cls) ?? { key: cls, label, batchIds: [] };
      g.batchIds.push(b.id);
      byClass.set(cls, g);
    }
    return [...byClass.values()];
  });

  protected readonly preview = computed(() => {
    const name = this.centre.centre()?.name ?? 'your ' + this.labels.l().orgLower;
    const month = monthName(monthKey());
    const firstGroup = this.groups()[0];
    const lines = this.regularHeads()
      .filter((h) => h.name.trim() && !h.optional)
      .slice(0, 2)
      .map((h) => {
        const amt = Number(h.sameForAll ? h.amount : firstGroup ? h.amounts[firstGroup.key] : 0) || 0;
        return `${h.name} ${rupees(amt)}`;
      });
    const body = lines.length ? lines.join(', ') : 'Tuition fee ₹2,500';
    return `Namaste! Aarav's ${month} fees at ${name}: ${body}. Due on ${this.settings().dueDay} ${month.slice(0, 3)}. Pay here:`;
  });

  private keySeq = 0;

  constructor() {
    if (!this.centre.centre()) this.centre.load().subscribe();
    forkJoin([this.batchService.list(), this.fees.getSetup()]).subscribe(([batches, setup]) => {
      this.batches.set(batches);
      if (setup.settings) this.settings.set(setup.settings);
      this.heads.set(setup.heads.length ? setup.heads.map((h) => this.toDraft(h)) : this.presets());
      this.loaded.set(true);
    });
  }

  protected updateHead(key: string, patch: Partial<HeadDraft>): void {
    this.heads.update((list) => list.map((h) => (h.key === key ? { ...h, ...patch } : h)));
  }

  /** Only one fee can be the transport fee; it is always opted-in and monthly. */
  protected setTransport(key: string, on: boolean): void {
    this.heads.update((list) =>
      list.map((h) =>
        h.key === key
          ? { ...h, transport: on, ...(on ? { optional: true, frequency: 'Monthly' as FeeFrequency } : {}) }
          : on ? { ...h, transport: false } : h,
      ),
    );
  }

  /** The saved transport fee (transport rates can be set once it is saved). */
  protected readonly savedTransport = computed(() => this.heads().find((h) => h.transport && h.id) ?? null);

  protected setAmount(head: HeadDraft, groupKey: string | null, value: string): void {
    const digits = String(value ?? '').replace(/\D/g, '').slice(0, 6);
    if (groupKey === null) this.updateHead(head.key, { amount: digits });
    else this.updateHead(head.key, { amounts: { ...head.amounts, [groupKey]: digits } });
  }

  protected addHead(): void {
    this.heads.update((list) => [...list, this.blank('', 'Monthly', false, true)]);
  }

  protected removeHead(head: HeadDraft): void {
    if (head.id && !confirm(`Remove "${head.name}"? Unpaid ${head.name} fees will be cancelled.`)) return;
    this.heads.update((list) => list.filter((h) => h.key !== head.key));
  }

  /** Yes = add the admission fee card (amounts per batch/class); No = remove it (unpaid admission fees are cancelled). */
  protected setAdmissionFee(on: boolean): void {
    const current = this.admissionDraft();
    if (on && !current) {
      this.heads.update((list) => [...list, { ...this.blank('Admission fee', 'OneTime', false, true), admission: true }]);
    } else if (!on && current) {
      if (current.id && !confirm('Stop charging an admission fee? Unpaid admission fees will be cancelled.')) return;
      this.heads.update((list) => list.filter((h) => !h.admission));
    }
  }

  protected toggle(key: ReminderKey): void {
    this.settings.update((s) => ({ ...s, [key]: !s[key] }));
  }

  protected setSetting(key: 'dueDay' | 'sessionStartMonth', value: number): void {
    this.settings.update((s) => ({ ...s, [key]: Number(value) }));
  }

  // ---------- late fee and sibling discount ----------
  protected readonly lateTypes: { id: LateFeeType; label: string }[] = [
    { id: 'None', label: 'None' },
    { id: 'Once', label: 'Fixed fine' },
    { id: 'PerDay', label: 'Per day' },
  ];
  protected readonly siblingTypes: { id: SiblingDiscountType; label: string }[] = [
    { id: 'None', label: 'None' },
    { id: 'Percent', label: '%' },
    { id: 'Amount', label: '₹' },
  ];
  /** Saved fees the sibling discount can be limited to (a new fee can be chosen after saving). */
  protected readonly savedHeads = computed(() => this.heads().filter((h) => h.id && !h.admission));

  protected setLate(patch: Partial<FeeSettings>): void {
    this.settings.update((s) => ({ ...s, ...patch }));
  }

  /** Fees the sibling discount applies to. None ticked = every fee. */
  protected readonly siblingHeadIds = computed(() => {
    const s = this.settings();
    return s.siblingDiscountHeadIds ?? (s.siblingDiscountHeadId ? [s.siblingDiscountHeadId] : []);
  });

  protected toggleSiblingHead(id: string): void {
    const ids = this.siblingHeadIds();
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    this.setLate({ siblingDiscountHeadIds: next, siblingDiscountHeadId: next.length === 1 ? next[0] : null });
  }

  protected num(v: string): number {
    return Number(String(v ?? '').replace(/\D/g, '').slice(0, 7)) || 0;
  }

  protected readonly lateExample = computed(() => {
    const s = this.settings();
    const after = s.lateFeeAfterDays ?? 0;
    const start = after === 0 ? 'the day after the due date' : `${after} days after the due date`;
    if (s.lateFeeType === 'Once' && (s.lateFeeAmount ?? 0) > 0) return `${rupees(s.lateFeeAmount!)} is added once, ${start}, to every fee still unpaid.`;
    if (s.lateFeeType === 'PerDay' && (s.lateFeeAmount ?? 0) > 0) {
      const max = (s.lateFeeMax ?? 0) > 0 ? `, up to ${rupees(s.lateFeeMax!)} per fee` : '';
      return `${rupees(s.lateFeeAmount!)} a day is added from ${start}${max}, until the fee is paid.`;
    }
    return 'No late fee.';
  });

  protected save(): void {
    const heads = this.heads()
      .filter((h) => h.name.trim())
      .map((h) => this.fromDraft(h));
    const charged = heads.filter((h) => h.transport || Object.values(h.amounts).some((a) => a > 0));
    if (this.heads().some((h) => !h.name.trim())) {
      this.error.set('Give every fee a name, or remove the empty one.');
      return;
    }
    const adm = this.admissionDraft();
    if (adm && !Object.values(this.fromDraft(adm).amounts).some((a) => a > 0)) {
      this.error.set('Enter the admission fee amount, or choose No.');
      return;
    }
    if (charged.length === 0) {
      this.error.set('Enter an amount for at least one fee.');
      return;
    }
    this.error.set('');
    this.busy.set(true);
    const settings = { ...this.settings(), siblingDiscountHeadIds: this.siblingHeadIds() };
    this.fees.saveSetup({ settings, heads }).subscribe({
      next: () => {
        this.toast.show('Fees saved. Reminders are on.');
        this.router.navigateByUrl('/dashboard');
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  private presets(): HeadDraft[] {
    if (!this.labels.isSchool()) return [this.blank('Tuition fee', 'Monthly', false, false)];
    return [
      this.blank('Tuition fee', 'Monthly', false, false),
      { ...this.blank('Transport', 'Monthly', true, true), transport: true },
      this.blank('Annual fee', 'Yearly', false, false),
    ];
  }

  private blank(name: string, frequency: FeeFrequency, optional: boolean, sameForAll: boolean): HeadDraft {
    return { key: `k${this.keySeq++}`, id: '', name, frequency, optional, sameForAll, amount: '', amounts: {}, admission: false, transport: false };
  }

  private toDraft(h: FeeHead): HeadDraft {
    const amounts: Record<string, string> = {};
    for (const g of this.groups()) {
      const a = h.amounts[g.batchIds[0]!];
      if (a) amounts[g.key] = String(a);
    }
    const values = Object.values(h.amounts).filter((a) => a > 0);
    const same = values.length > 0 && values.every((a) => a === values[0]) && values.length === this.batches().length;
    return {
      key: `k${this.keySeq++}`,
      id: h.id,
      name: h.name,
      frequency: h.frequency,
      optional: h.optional,
      sameForAll: same && this.groups().length > 1,
      amount: same ? String(values[0]) : '',
      amounts,
      admission: !!h.admissionFee,
      transport: !!h.transport,
    };
  }

  private fromDraft(h: HeadDraft): FeeHead {
    const amounts: Record<string, number> = {};
    for (const g of this.groups()) {
      const n = Number(h.sameForAll ? h.amount : h.amounts[g.key]) || 0;
      if (n > 0) g.batchIds.forEach((id) => (amounts[id] = n));
    }
    return h.admission
      ? { id: h.id, name: h.name.trim() || 'Admission fee', frequency: 'OneTime', optional: false, amounts, admissionFee: true }
      : h.transport
        ? { id: h.id, name: h.name.trim(), frequency: 'Monthly', optional: true, amounts, transport: true }
        : { id: h.id, name: h.name.trim(), frequency: h.frequency, optional: h.optional, amounts };
  }
}
