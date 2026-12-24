import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Batch, FeeSettings, StudentFees } from '../../core/models/models';
import { LabelService } from '../../core/labels';
import { BatchService } from '../../core/services/batch.service';
import { FeeService, FeeTab } from '../../core/services/fee.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { initials, isoDate, monthKey, monthName, niceDate, rupees } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { TPipe } from '../../core/i18n/i18n.service';
import { ToastService } from '../../shared/toast';
import { PaymentSheet } from './payment-sheet';

@Component({
  selector: 'app-fee-list',
  imports: [FormsModule, RouterLink, Icon, TPipe, PaymentSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './fee-list.html',
  styleUrl: './fees.scss',
})
export class FeeList {
  private readonly fees = inject(FeeService);
  private readonly batchService = inject(BatchService);
  private readonly toast = inject(ToastService);
  protected readonly labels = inject(LabelService);

  protected readonly tabs: FeeTab[] = ['Pending', 'Paid', 'All'];
  protected readonly tab = signal<FeeTab>('Pending');
  protected readonly month = signal(monthKey());
  protected readonly batchId = signal('');
  protected readonly search = signal('');
  protected readonly rows = signal<StudentFees[]>([]);
  /** Students matching the tab, month, search and batch (all pages). */
  protected readonly total = signal(0);
  protected readonly loadingMore = signal(false);
  protected readonly hasMore = computed(() => this.rows().length < this.total());
  private page = 1;
  /** Goes up with every new search, so a slow old reply can't overwrite a newer one. */
  private request = 0;
  protected readonly batches = signal<Batch[]>([]);
  protected readonly loading = signal(true);
  /** The list could not be loaded. Shown instead of "nothing here", which would be wrong. */
  protected readonly failed = signal(false);
  protected readonly settings = signal<FeeSettings | null | undefined>(undefined);
  protected readonly reminding = signal(false);

  /** Student whose payment sheet is open. */
  protected readonly selected = signal<StudentFees | null>(null);

  protected readonly rupees = rupees;
  protected readonly initials = initials;
  protected readonly niceDate = niceDate;
  protected readonly monthName = monthName;
  protected readonly today = isoDate();

  protected readonly months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date();
    d.setMonth(d.getMonth() - i, 1);
    return monthKey(d);
  });

  // Totals for everyone who matches, worked out by the API (the screen only holds the pages loaded so far).
  protected readonly pendingTotal = signal(0);
  protected readonly pendingCount = signal(0);
  protected readonly paidTotal = signal(0);

  private searchTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.fees.getSetup().subscribe((s) => this.settings.set(s.settings));
    this.batchService.list().subscribe((b) => this.batches.set(b));
    this.load();
  }

  protected setTab(t: FeeTab): void {
    this.tab.set(t);
    this.load();
  }

  protected setMonth(m: string): void {
    this.month.set(m);
    this.load();
  }

  protected setBatch(id: string): void {
    this.batchId.set(id);
    this.load();
  }

  protected onSearch(v: string): void {
    this.search.set(v);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.load(), 300);
  }

  protected statusText(r: StudentFees): string {
    if (r.pending === 0) return 'Paid';
    if (r.maxDaysLate > 0) return `${r.maxDaysLate} days late`;
    if (r.nextDueDate === this.today) return 'Due today';
    return r.nextDueDate ? `Due ${niceDate(r.nextDueDate)}` : '';
  }

  protected badgeClass(r: StudentFees): string {
    return r.pending === 0 ? 'ok' : r.maxDaysLate > 0 ? 'warn' : '';
  }

  protected headsSummary(r: StudentFees): string {
    const pending = r.dues.filter((d) => d.status === 'Pending');
    const list = pending.length ? pending : r.dues;
    const names = [...new Set(list.map((d) => d.headName))];
    return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  }

  protected open(r: StudentFees): void {
    this.selected.set(r);
  }

  protected onSheetClosed(changed: boolean): void {
    this.selected.set(null);
    if (changed) this.load();
  }

  protected remindAll(): void {
    this.reminding.set(true);
    this.fees.remindAll(this.month()).subscribe({
      error: (e) => {
        // e.g. "Your free trial's 500 WhatsApp messages are used up. Choose a plan to keep sending messages."
        this.reminding.set(false);
        this.toast.error(errorMessage(e), 7000);
      },
      next: (res) => {
        this.reminding.set(false);
        // WhatsApp messages ran out part-way (free trial total or monthly limit): say how many weren't sent.
        if (res.notSent) this.toast.show(`${res.sent} reminders queued, ${res.notSent} not sent. ${res.message ?? ''}`, 7000);
        else this.toast.show(`${res.sent} reminders queued on WhatsApp`);
        this.load();
      },
    });
  }

  /** Next 50 students, added below the ones already shown. */
  protected more(): void {
    if (this.loadingMore() || !this.hasMore()) return;
    this.loadingMore.set(true);
    this.fetch(this.page + 1, this.request);
  }

  /** First page for the current tab, month, search and batch. */
  protected load(): void {
    this.failed.set(false);
    this.fetch(1, ++this.request);
  }

  private fetch(page: number, request: number): void {
    this.fees.page(this.tab(), this.search(), this.month(), this.batchId(), page).subscribe({
      next: (res) => {
        if (request !== this.request) return; // the filters changed while this was loading
        this.page = res.page;
        this.total.set(res.total);
        this.pendingTotal.set(res.pendingTotal);
        this.pendingCount.set(res.pendingCount);
        this.paidTotal.set(res.paidTotal);
        this.rows.update((rows) => {
          if (page === 1) return res.items;
          const seen = new Set(rows.map((r) => r.studentId));
          return [...rows, ...res.items.filter((r) => !seen.has(r.studentId))];
        });
        this.loading.set(false);
        this.loadingMore.set(false);
      },
      error: (e) => {
        if (request !== this.request) return;
        this.loading.set(false);
        this.loadingMore.set(false);
        if (page === 1) {
          this.rows.set([]);
          this.total.set(0);
          this.failed.set(true);
        }
        this.toast.error(errorMessage(e));
      },
    });
  }
}
