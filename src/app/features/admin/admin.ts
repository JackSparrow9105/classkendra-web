import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminPaidVia, AdminPlan, AdminSchool, AdminSchoolDetail } from '../../core/models/models';
import { AdminService } from '../../core/services/admin.service';
import { AuthService } from '../../core/services/auth.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { BottomSheet } from '../../shared/bottom-sheet';
import { niceDate, rupees } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';

/**
 * ClassKendra admin: every school, its plan and when it ends. Activate or extend a plan when a school pays
 * by cash, bank transfer or UPI to you, and give more trial days. Only for the API's Admin:Phones.
 */
@Component({
  selector: 'app-admin',
  imports: [FormsModule, RouterLink, Icon, BottomSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin.html',
  styleUrl: './admin.scss',
})
export class Admin {
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  protected readonly auth = inject(AuthService);
  protected readonly rupees = rupees;
  protected readonly niceDate = niceDate;

  protected readonly schools = signal<AdminSchool[]>([]);
  protected readonly plans = signal<AdminPlan[]>([]);
  protected readonly loaded = signal(false);
  protected readonly search = signal('');
  protected readonly filter = signal<'all' | 'soon' | 'ended' | 'trial'>('all');
  protected readonly error = signal('');

  /** Open school (bottom sheet). */
  protected readonly detail = signal<AdminSchoolDetail | null>(null);
  protected readonly busy = signal(false);
  protected readonly formError = signal('');
  protected readonly paidVias: AdminPaidVia[] = ['Bank', 'UPI', 'Cash', 'Cheque', 'Free'];
  protected readonly monthOptions = [1, 3, 6, 12, 24];

  // Activate form
  protected planCode = '';
  protected months = 12;
  protected amount = 0;
  protected paidVia: AdminPaidVia = 'Bank';
  protected note = '';
  protected trialDays = 7;

  protected readonly shown = computed(() => {
    const f = this.filter();
    return this.schools().filter((s) =>
      f === 'all' ? true
        : f === 'soon' ? (s.state === 'Active' || s.state === 'Trial') && s.daysLeft !== null && s.daysLeft <= 7
        : f === 'ended' ? s.state === 'Expired'
        : s.state === 'Trial');
  });

  protected readonly counts = computed(() => {
    const all = this.schools();
    return {
      trial: all.filter((s) => s.state === 'Trial').length,
      paid: all.filter((s) => s.state === 'Active').length,
      ended: all.filter((s) => s.state === 'Expired').length,
    };
  });

  /** Plans for the open school's type (school or coaching). */
  protected readonly plansForSchool = computed(() => {
    const d = this.detail();
    return d ? this.plans().filter((p) => p.institutionType === d.school.institutionType) : [];
  });

  private searchTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.load();
    this.admin.plans().subscribe({ next: (p) => this.plans.set(p), error: () => undefined });
  }

  protected onSearch(value: string): void {
    this.search.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.load(), 300);
  }

  protected load(): void {
    this.admin.schools(this.search().trim()).subscribe({
      next: (s) => {
        this.schools.set(s);
        this.loaded.set(true);
        this.error.set('');
      },
      error: (e) => {
        this.loaded.set(true);
        this.error.set(errorMessage(e));
      },
    });
  }

  protected open(s: AdminSchool): void {
    this.formError.set('');
    this.admin.school(s.id).subscribe({
      next: (d) => {
        this.detail.set(d);
        // Start from what the school has now (or its last paid plan), yearly.
        const last = d.payments.find((p) => p.status === 'Active');
        const plans = this.plansForSchool();
        this.planCode = plans.find((p) => p.code === s.planCode)?.code ?? plans.find((p) => p.code === last?.planCode)?.code ?? plans[0]?.code ?? '';
        this.months = 12;
        this.paidVia = 'Bank';
        this.note = '';
        this.trialDays = 7;
        this.priceChanged();
      },
      error: (e) => this.toast.error(errorMessage(e), 5000),
    });
  }

  protected close(): void {
    this.detail.set(null);
  }

  /** Amount = the plan's price for the months chosen (yearly price per 12 months). Can be changed. */
  protected priceChanged(): void {
    const p = this.plans().find((x) => x.code === this.planCode);
    if (!p) return;
    this.amount = this.paidVia === 'Free' ? 0
      : this.months % 12 === 0 ? p.yearly * (this.months / 12) : p.monthly * this.months;
  }

  protected activate(): void {
    const d = this.detail();
    if (!d || !this.planCode) return;
    this.busy.set(true);
    this.formError.set('');
    this.admin.activate(d.school.id, {
      plan: this.planCode, months: this.months, amount: this.amount, paidVia: this.paidVia, note: this.note.trim(),
    }).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.detail.set(res);
        this.toast.show(`${res.school.name}: paid until ${niceDate(res.school.endsOn ?? '')}`, 4000);
        this.load();
      },
      error: (e) => {
        this.busy.set(false);
        this.formError.set(errorMessage(e));
      },
    });
  }

  protected extendTrial(): void {
    const d = this.detail();
    if (!d) return;
    this.busy.set(true);
    this.formError.set('');
    this.admin.extendTrial(d.school.id, this.trialDays).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.detail.set(res);
        this.toast.show(`Trial now ends ${niceDate(res.school.endsOn ?? '')}`, 4000);
        this.load();
      },
      error: (e) => {
        this.busy.set(false);
        this.formError.set(errorMessage(e));
      },
    });
  }

  /** "12 days left", "ends today", "ended 3 days ago". */
  protected daysText(s: AdminSchool): string {
    if (s.daysLeft === null) return '';
    if (s.daysLeft > 1) return `${s.daysLeft} days left`;
    if (s.daysLeft === 1) return '1 day left';
    if (s.daysLeft === 0) return 'ends today';
    return `ended ${-s.daysLeft} day${s.daysLeft === -1 ? '' : 's'} ago`;
  }

  protected stateClass(s: AdminSchool): string {
    if (s.state === 'Expired') return 'warn';
    if (s.daysLeft !== null && s.daysLeft <= 7) return 'warn';
    return s.state === 'Active' ? 'ok' : '';
  }
}
