import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Batch, StudentImportRow } from '../../core/models/models';
import { LabelService } from '../../core/labels';
import { lastBatch, rememberBatch } from '../../core/last-batch';
import { BatchService } from '../../core/services/batch.service';
import { StudentService } from '../../core/services/student.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';

type Col = 'name' | 'phone' | 'parentName' | 'admissionNo';

interface Row {
  key: number;
  name: string;
  phone: string;
  parentName: string;
  admissionNo: string;
  /** Why the server didn't add this row (it stays in the table to be fixed). */
  problem: string;
}

const START_ROWS = 10;

/**
 * Quick-add table: pick the class once, then type students row by row (or paste rows copied from Excel)
 * and save them together. They are added as existing students (no admission fee, no WhatsApp), the same
 * as the Excel import, which this uses (POST /students/import).
 */
@Component({
  selector: 'app-quick-add',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './quick-add.html',
  styleUrl: './students.scss',
})
export class QuickAdd {
  private readonly students = inject(StudentService);
  private readonly batchService = inject(BatchService);
  private readonly toast = inject(ToastService);
  protected readonly labels = inject(LabelService);

  /** ?batch=<id> (from a class). */
  readonly batch = input<string>();

  protected readonly batches = signal<Batch[]>([]);
  protected readonly batchId = signal('');
  protected readonly batchName = computed(() => this.batches().find((b) => b.id === this.batchId())?.name ?? '');
  protected readonly rows = signal<Row[]>([]);
  protected readonly showMore = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly submitted = signal(false);
  protected readonly addedTotal = signal(0);
  private nextKey = 1;

  protected readonly cols = computed<{ id: Col; label: string; placeholder: string }[]>(() => [
    { id: 'name', label: 'Student name', placeholder: 'Name' },
    { id: 'parentName', label: 'Parent name', placeholder: 'Parent name' },
    { id: 'phone', label: 'Parent phone', placeholder: '10 digits' },
    ...(this.showMore() ? ([{ id: 'admissionNo', label: 'Admission no.', placeholder: 'optional' }] as const) : []),
  ]);

  /** Rows with anything typed in them. */
  protected readonly filled = computed(() => this.rows().filter((r) => !isBlank(r)));
  protected readonly problems = computed(() => {
    const seen = new Map<string, number>();
    const out = new Map<number, string>();
    for (const r of this.filled()) {
      if (!r.name.trim()) out.set(r.key, 'Enter the name');
      else if (!r.parentName.trim()) out.set(r.key, "Enter the parent's name");
      else if (!/^[6-9]\d{9}$/.test(r.phone)) out.set(r.key, 'Phone must be a 10-digit mobile number');
      else {
        const k = `${r.name.trim().toLowerCase()}|${r.phone}`;
        if (seen.has(k)) out.set(r.key, 'Same name and phone as another row');
        seen.set(k, r.key);
      }
    }
    return out;
  });

  constructor() {
    this.rows.set(this.blankRows(START_ROWS));
    this.batchService.list().subscribe((list) => {
      this.batches.set(list);
      const has = (id: string | null | undefined) => !!id && list.some((b) => b.id === id);
      const pick = has(this.batch()) ? this.batch()! : has(lastBatch()) ? lastBatch()! : list.length === 1 ? list[0]!.id : '';
      this.batchId.set(pick);
    });
  }

  protected pickBatch(id: string): void {
    this.batchId.set(id);
  }

  protected value(r: Row, c: Col): string {
    return c === 'phone' ? r.phone : r[c];
  }

  protected problem(r: Row): string {
    if (r.problem) return r.problem;
    return this.submitted() ? (this.problems().get(r.key) ?? '') : '';
  }

  protected set(key: number, c: Col, raw: string): void {
    const v = c === 'phone' ? raw.replace(/\D/g, '').slice(-10) : raw;
    this.rows.update((list) => list.map((r) => (r.key === key ? { ...r, [c]: v, problem: '' } : r)));
    // Typing in the last row: there's always an empty one below.
    const list = this.rows();
    if (list[list.length - 1]!.key === key && v) this.rows.update((l) => [...l, ...this.blankRows(1)]);
  }

  /** Enter moves down the same column, like Excel. */
  protected onEnter(event: Event, index: number, c: Col): void {
    event.preventDefault();
    if (index === this.rows().length - 1) this.rows.update((l) => [...l, ...this.blankRows(1)]);
    setTimeout(() => this.focus(index + 1, c));
  }

  /** Rows copied from Excel or Google Sheets (tabs between cells, one student per line) fill the table from here. */
  protected onPaste(event: ClipboardEvent, index: number, c: Col): void {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!/[\t\n]/.test(text.trim())) return;   // a single value: normal paste
    event.preventDefault();
    const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
    const order = this.cols().map((x) => x.id);
    const start = order.indexOf(c);
    this.rows.update((list) => {
      const out = [...list];
      lines.forEach((line, n) => {
        const cells = line.split('\t');
        while (out.length <= index + n) out.push(...this.blankRows(1));
        const row = { ...out[index + n]!, problem: '' };
        cells.forEach((cell, j) => {
          const col = order[start + j];
          if (!col) return;
          row[col] = col === 'phone' ? cell.replace(/\D/g, '').slice(-10) : cell.trim();
        });
        out[index + n] = row;
      });
      if (!isBlank(out[out.length - 1]!)) out.push(...this.blankRows(1));
      return out;
    });
  }

  protected removeRow(key: number): void {
    this.rows.update((list) => {
      const out = list.filter((r) => r.key !== key);
      return out.length ? out : this.blankRows(1);
    });
  }

  protected addRows(): void {
    this.rows.update((list) => [...list, ...this.blankRows(START_ROWS)]);
  }

  protected save(): void {
    this.submitted.set(true);
    this.error.set('');
    if (!this.batchId()) {
      this.error.set(`Choose the ${this.labels.l().groupLower} first.`);
      return;
    }
    const sent = this.filled();
    if (!sent.length) {
      this.error.set('Type at least one student.');
      return;
    }
    if (this.problems().size) {
      this.error.set('Fix the rows marked in red, or remove them.');
      return;
    }
    const batchId = this.batchId();
    const batchName = this.batchName();
    const rows: StudentImportRow[] = sent.map((r) => ({
      name: r.name.trim(),
      parentPhone: r.phone,
      batchName,
      admissionNo: r.admissionNo.trim() || undefined,
      parentName: r.parentName.trim(),
    }));
    this.busy.set(true);
    this.students.import(rows).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.submitted.set(false);
        // The API numbers rows from 2 (row 1 is the header in Excel).
        const skipped = new Map(res.skipped.map((s) => [sent[s.row - 2]?.key, s.reason]));
        const keep = sent.filter((r) => skipped.has(r.key)).map((r) => ({ ...r, problem: skipped.get(r.key)! }));
        this.rows.set([...keep, ...this.blankRows(Math.max(START_ROWS - keep.length, 1))]);
        this.addedTotal.update((n) => n + res.added);
        if (res.added) {
          rememberBatch(batchId);
          this.toast.show(`${res.added} students added to ${batchName}`);
        }
        if (keep.length) this.error.set(`${keep.length} not added. They're still in the table with the reason.`);
        else setTimeout(() => this.focus(0, 'name'));
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  private focus(index: number, c: Col): void {
    document.getElementById(`qa-${index}-${c}`)?.focus();
  }

  private blankRows(n: number): Row[] {
    return Array.from({ length: n }, () => ({ key: this.nextKey++, name: '', phone: '', parentName: '', admissionNo: '', problem: '' }));
  }
}

function isBlank(r: Row): boolean {
  return !r.name.trim() && !r.phone && !r.parentName.trim() && !r.admissionNo.trim();
}
