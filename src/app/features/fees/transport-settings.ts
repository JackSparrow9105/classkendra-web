import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TransportModel, TransportPlan, TransportSetup, TransportSlab } from '../../core/models/models';
import { FeeService } from '../../core/services/fee.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { monthKey, monthName, rupees } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';

/** Editable slab row. Strings so fields can be empty while typing. */
interface SlabDraft {
  key: number;
  fromKm: string;
  toKm: string;
  amount: string;
}

/**
 * Fee setup → Transport charges (schools). The school charges transport either Flat (the per-class amounts on the
 * transport fee) or by distance slabs (₹ per month by km). A change always starts on the 1st of a coming month, so
 * bills already raised never change. Saved on its own (PUT /fees/transport), separately from the rest of fee setup.
 */
@Component({
  selector: 'app-transport-settings',
  imports: [FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transport-settings.html',
  styleUrl: './fees.scss',
})
export class TransportSettings {
  private readonly fees = inject(FeeService);
  private readonly toast = inject(ToastService);

  readonly headName = input('Transport');

  protected readonly rupees = rupees;
  protected readonly setup = signal<TransportSetup | null>(null);
  protected readonly loadError = signal('');
  protected readonly editing = signal(false);
  protected readonly model = signal<TransportModel>('Flat');
  protected readonly slabs = signal<SlabDraft[]>([]);
  protected readonly from = signal(this.nextMonth());
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  /** Earliest month a change can start: next month. */
  protected readonly minMonth = this.nextMonth();

  /** What the school is charging this month. */
  protected readonly currentModel = computed<TransportModel>(() => this.setup()?.current?.model ?? 'Flat');

  /** "0–3 km ₹800, 3–7 km ₹1,200, 7 km and above ₹1,600" for the scheduled change. */
  protected readonly scheduledSlabs = computed(() =>
    (this.setup()?.scheduled?.slabs ?? []).map((x) => `${this.slabText(x)} ${rupees(x.monthlyAmount)}`).join(', '));

  private seq = 0;

  constructor() {
    this.load();
  }

  protected load(): void {
    this.fees.getTransport().subscribe({
      next: (s) => this.setup.set(s),
      error: (e) => this.loadError.set(errorMessage(e)),
    });
  }

  protected slabText(s: TransportSlab): string {
    return s.toKm == null ? `${s.fromKm} km and above` : `${s.fromKm}–${s.toKm} km`;
  }

  protected planText(p: TransportPlan): string {
    return p.model === 'Flat' ? 'Flat rate per class (amounts on the transport fee above)' : 'By distance';
  }

  /** Start editing from the scheduled plan, else the current one, else three example slabs. */
  protected startEdit(): void {
    const s = this.setup();
    const base = s?.scheduled ?? s?.current ?? null;
    this.model.set(base?.model ?? 'DistanceSlab');
    const slabs = base?.slabs.length
      ? base.slabs
      : [{ fromKm: 0, toKm: 3, monthlyAmount: 0 }, { fromKm: 3, toKm: 7, monthlyAmount: 0 }, { fromKm: 7, toKm: null, monthlyAmount: 0 }];
    this.slabs.set(slabs.map((x) => ({ key: this.seq++, fromKm: String(x.fromKm), toKm: x.toKm == null ? '' : String(x.toKm), amount: x.monthlyAmount ? String(x.monthlyAmount) : '' })));
    this.from.set(s?.scheduled?.effectiveFrom ?? this.minMonth);
    this.error.set('');
    this.editing.set(true);
  }

  protected setKm(row: SlabDraft, field: 'fromKm' | 'toKm', value: string): void {
    const clean = String(value ?? '').replace(/[^\d.]/g, '').slice(0, 5);
    this.slabs.update((list) => {
      const i = list.findIndex((r) => r.key === row.key);
      const next = list.map((r) => (r.key === row.key ? { ...r, [field]: clean } : r));
      // Each slab starts where the one before ends, so gaps are hard to make.
      if (field === 'toKm' && i >= 0 && i < next.length - 1) next[i + 1] = { ...next[i + 1]!, fromKm: clean };
      return next;
    });
  }

  protected setAmount(row: SlabDraft, value: string): void {
    const digits = String(value ?? '').replace(/\D/g, '').slice(0, 6);
    this.slabs.update((list) => list.map((r) => (r.key === row.key ? { ...r, amount: digits } : r)));
  }

  /** Splits the last ("and above") slab: the new last slab starts 5 km further on. */
  protected addSlab(): void {
    this.slabs.update((list) => {
      const last = list[list.length - 1];
      const from = Number(last?.fromKm || 0);
      const end = String(from + 5);
      const kept = last ? [...list.slice(0, -1), { ...last, toKm: end }] : [];
      return [...kept, { key: this.seq++, fromKm: last ? end : '0', toKm: '', amount: '' }];
    });
  }

  protected removeSlab(row: SlabDraft): void {
    this.slabs.update((list) => {
      if (list.length <= 1) return list;
      const i = list.findIndex((r) => r.key === row.key);
      const next = list.filter((r) => r.key !== row.key);
      if (i > 0 && i < list.length) {
        // Close the gap: the slab after takes over from the removed one's start; the last stays open-ended.
        if (next[i]) next[i] = { ...next[i]!, fromKm: list[i]!.fromKm };
        else next[i - 1] = { ...next[i - 1]!, toKm: '' };
      } else if (i === 0 && next[0]) {
        next[0] = { ...next[0], fromKm: '0' };
      }
      return next;
    });
  }

  protected save(): void {
    const slabs: TransportSlab[] = this.model() === 'DistanceSlab'
      ? this.slabs().map((r, i, all) => ({
          fromKm: Number(r.fromKm || 0),
          toKm: i === all.length - 1 ? null : Number(r.toKm || 0),
          monthlyAmount: Number(r.amount || 0),
        }))
      : [];
    if (this.model() === 'DistanceSlab' && slabs.some((x) => x.monthlyAmount <= 0)) {
      this.error.set('Enter a monthly amount for every slab.');
      return;
    }
    this.error.set('');
    this.busy.set(true);
    this.fees.saveTransport({ model: this.model(), effectiveFrom: this.from(), slabs }).subscribe({
      next: (s) => {
        this.setup.set(s);
        this.busy.set(false);
        this.editing.set(false);
        this.toast.show(`Transport rates saved from ${this.monthLabel(this.from())}.`);
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  protected cancelScheduled(p: TransportPlan): void {
    if (!confirm(`Cancel the transport rate change planned from ${this.monthLabel(p.effectiveFrom)}?`)) return;
    this.fees.cancelScheduledTransport(p.id).subscribe({
      next: (s) => this.setup.set(s),
      error: (e) => this.toast.error(errorMessage(e)),
    });
  }

  /** "2027-01" → "January 2027" */
  protected monthLabel(key: string): string {
    return `${monthName(key)} ${key.slice(0, 4)}`;
  }

  private nextMonth(): string {
    const [y, m] = monthKey().split('-').map(Number);
    const d = new Date(y!, m!, 1);   // month index m = next month
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
}
