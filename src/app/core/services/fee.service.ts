import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { MockDb, MockState } from '../mock/mock-db';
import {
  FeeDue,
  FeeDueView,
  FeesPage,
  FamilyMember,
  FamilyPaymentRequest,
  FeeHead,
  OpeningBalance,
  UpcomingFee,
  Refund,
  RefundMode,
  FeeSettings,
  FeeSetupRequest,
  TransportPlanInput,
  TransportSetup,
  Payment,
  PaymentView,
  RecordPaymentRequest,
  StudentFeeHistory,
  StudentFees,
} from '../models/models';
import { sessionYear } from '../fees/schedule';
import { feeReminderText, receiptText } from '../messages/templates';
import { daysBetween, isoDate, monthKey } from '../../shared/format';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';

export type FeeTab = 'Pending' | 'Paid' | 'All';

/** POST /fees/remind(-all). notSent + message: the WhatsApp messages ran out part-way (free trial total or monthly limit). */
export interface RemindResult {
  sent: number;
  notSent?: number;
  message?: string;
}

export interface FeeSetup {
  settings: FeeSettings | null;
  heads: FeeHead[];
}

@Injectable({ providedIn: 'root' })
export class FeeService {
  private readonly api = inject(ApiService);
  private readonly mock = inject(MockDb);
  private readonly auth = inject(AuthService);

  /** GET /fees/setup -> { settings, heads } */
  getSetup(): Observable<FeeSetup> {
    if (!environment.useMock) return this.api.get<FeeSetup>('fees/setup');
    const s = this.mock.snapshot;
    return this.mock.respond({ settings: s.feeSettings, heads: s.heads }, 150);
  }

  /** GET /fees/transport — how the school charges transport (schools, live API only). */
  getTransport(): Observable<TransportSetup> {
    return this.api.get<TransportSetup>('fees/transport');
  }

  /** PUT /fees/transport — new rates (Flat or distance slabs) from the 1st of a coming month. */
  saveTransport(input: TransportPlanInput): Observable<TransportSetup> {
    return this.api.put<TransportSetup>('fees/transport', input);
  }

  /** DELETE /fees/transport/{id} — cancel a change that hasn't started yet. */
  cancelScheduledTransport(id: string): Observable<TransportSetup> {
    return this.api.delete<TransportSetup>(`fees/transport/${id}`);
  }

  /**
   * PUT /fees/setup  { settings, heads }
   * New heads come with id "". Heads missing from the list are deleted and their unpaid dues cancelled.
   * Changing an amount affects dues raised from now on; already-raised dues keep their amount.
   */
  saveSetup(req: FeeSetupRequest): Observable<FeeSetup> {
    if (!environment.useMock) return this.api.put<FeeSetup>('fees/setup', req);
    this.mock.update((s) => {
      s.feeSettings = req.settings;
      const heads = req.heads.map((h) => ({ ...h, id: h.id || this.mock.id('head') }));
      const keep = new Set(heads.map((h) => h.id));
      s.dues = s.dues.filter((d) => keep.has(d.feeHeadId) || d.paidAmount > 0);
      s.heads = heads;
    });
    this.mock.ensureDues();
    return this.mock.respond({ settings: this.mock.snapshot.feeSettings, heads: this.mock.snapshot.heads }, 400);
  }

  /**
   * GET /fees?month=&status=&search=&batchId=  -> StudentFees[]
   * One row per student. "Pending" (which includes part-paid) also covers unpaid dues from earlier months.
   */
  list(tab: FeeTab, search = '', month = monthKey(), batchId = ''): Observable<StudentFees[]> {
    if (!environment.useMock) return this.api.get<StudentFees[]>('fees', { month, status: tab, search, batchId });
    this.mock.ensureDues(month);
    const s = this.mock.snapshot;
    const q = search.trim().toLowerCase();
    const dues = s.dues.filter((d) => {
      if (batchId && d.batchId !== batchId) return false;
      if (tab === 'Paid') return d.status === 'Paid' && d.month === month;
      if (tab === 'Pending') return d.status !== 'Paid' && d.month <= month;
      return d.month === month || (d.status !== 'Paid' && d.month < month);
    });
    const rows = groupByStudent(dues, s)
      .filter((r) => !q || r.studentName.toLowerCase().includes(q) || r.batchName.toLowerCase().includes(q))
      .sort((a, b) => (b.pending > 0 ? 1 : 0) - (a.pending > 0 ? 1 : 0) || b.maxDaysLate - a.maxDaysLate || a.studentName.localeCompare(b.studentName));
    return this.mock.respond(rows, 200);
  }

  /** GET /fees/page — the Fees screen, 50 students at a time, with totals for everyone who matches (real API only). */
  page(tab: FeeTab, search = '', month = monthKey(), batchId = '', page = 1, pageSize = 50): Observable<FeesPage> {
    return this.api.get<FeesPage>('fees/page', { month, status: tab, search, batchId, page, pageSize });
  }

  /**
   * POST /payments/{id}/cancel { reason } — owner or office staff. The payment is not deleted: it is marked
   * cancelled with the reason, its money goes back on the fees, and the owner is told when staff do it.
   */
  cancelPayment(id: string, reason: string): Observable<PaymentView> {
    return this.api.post<PaymentView>(`payments/${id}/cancel`, { reason });
  }

  /** GET /students/{id}/fees/upcoming — fees still to be raised this session, with due dates. */
  upcoming(studentId: string): Observable<UpcomingFee[]> {
    return this.api.get<UpcomingFee[]>(`students/${studentId}/fees/upcoming`);
  }

  /** POST /payments/{id}/restore { reason } — owner: a cancelled payment counts again (same receipt number). */
  restorePayment(id: string, reason: string): Observable<PaymentView> {
    return this.api.post<PaymentView>(`payments/${id}/restore`, { reason });
  }

  /** POST /payments/family — brothers and sisters paying together; one receipt per child, linked. */
  recordFamily(req: FamilyPaymentRequest): Observable<PaymentView[]> {
    return this.api.post<PaymentView[]>('payments/family', req);
  }

  /** GET /students/{id}/family — brothers and sisters (same parent phone) with what they owe. */
  family(studentId: string): Observable<FamilyMember[]> {
    return this.api.get<FamilyMember[]>(`students/${studentId}/family`);
  }

  /** POST /students/{id}/refunds — money given back, out of the student's advance. */
  refund(studentId: string, req: { amount: number; mode: RefundMode; refundedOn: string; reason: string }): Observable<Refund> {
    return this.api.post<Refund>(`students/${studentId}/refunds`, req);
  }

  /** POST /students/{id}/dues/{dueId}/waive — lower one fee. Money already paid above the new amount becomes advance. */
  waive(studentId: string, dueId: string, amount: number, reason: string): Observable<FeeDueView> {
    return this.api.post<FeeDueView>(`students/${studentId}/dues/${dueId}/waive`, { amount, reason });
  }

  /** POST /students/{id}/charges — an extra charge for this student (lab breakage, ID card…). */
  addCharge(studentId: string, req: { name: string; amount: number; dueDate: string; reason: string }): Observable<FeeDueView> {
    return this.api.post<FeeDueView>(`students/${studentId}/charges`, req);
  }

  /** PUT /students/{id}/opening-balance — previous dues and advance from before ClassKendra (0 removes). */
  setOpening(studentId: string, previousDues: number, advancePaid: number, asOn: string): Observable<OpeningBalance> {
    return this.api.put<OpeningBalance>(`students/${studentId}/opening-balance`, { previousDues, advancePaid, asOn });
  }

  /** GET /students/{id}/fees — every bill and receipt for the current session. */
  history(studentId: string): Observable<StudentFeeHistory> {
    if (!environment.useMock) return this.api.get<StudentFeeHistory>(`students/${studentId}/fees`);
    this.mock.ensureDues();
    const s = this.mock.snapshot;
    const student = s.students.find((x) => x.id === studentId);
    if (!student) return this.mock.fail('Student not found.');
    const start = s.feeSettings?.sessionStartMonth ?? 4;
    const sy = sessionYear(monthKey(), start);
    const inSession = (month: string) => sessionYear(month, start) === sy;
    const dues = s.dues
      .filter((d) => d.studentId === studentId && (inSession(d.month) || d.status !== 'Paid'))
      .map((d) => toView(d, s))
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate) || a.headName.localeCompare(b.headName));
    const payments = s.payments
      .filter((p) => p.studentId === studentId)
      .sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.receiptNo.localeCompare(a.receiptNo))
      .map((p) => toPaymentView(p, s));
    return this.mock.respond({
      student,
      batchName: s.batches.find((b) => b.id === student.batchId)?.name ?? '',
      dues,
      payments,
      balance: dues.reduce((t, d) => t + d.balance, 0),
      paidThisSession: payments.filter((p) => inSession(p.paidOn.slice(0, 7))).reduce((t, p) => t + p.amount, 0),
      payLink: this.mock.payLink(studentId),
    });
  }

  /**
   * POST /fees/remind  { studentIds } — one WhatsApp per family listing everything unpaid (outbox row; Hangfire sends).
   * Messages used up: an error with the reason when nothing was sent; notSent + message when they ran out part-way.
   */
  remind(studentIds: string[]): Observable<RemindResult> {
    if (!environment.useMock) return this.api.post<RemindResult>('fees/remind', { studentIds });
    let sent = 0;
    let notSent = 0;
    this.mock.update((s) => {
      const lang = s.centre?.messageLanguage ?? 'en';
      for (const id of studentIds) {
        const st = s.students.find((x) => x.id === id);
        const pending = s.dues.filter((d) => d.studentId === id && d.status !== 'Paid');
        if (!st || !pending.length) continue;
        if (!this.mock.canSendMessage()) { notSent++; continue; }
        pending.forEach((d) => d.remindersSent++);
        const amount = pending.reduce((t, d) => t + d.amount - d.paidAmount, 0);
        const oldest = pending.map((d) => d.dueDate).sort()[0]!;
        const late = daysBetween(oldest, isoDate());
        const dueText = late > 0 ? (lang === 'hi' ? `${late} दिन देर` : `${late} days late`) : `${lang === 'hi' ? 'देय' : 'due'} ${oldest.slice(8)}/${oldest.slice(5, 7)}`;
        this.mock.logMessage({
          studentId: id,
          recipientName: st.parentName || `${st.name}'s parent`,
          phone: st.parentPhone,
          type: 'FeeReminder',
          text: feeReminderText(lang, { org: s.centre?.name ?? '', student: st.name, amount, dueText, link: this.mock.payLink(id) }),
        });
        sent++;
      }
    });
    if (notSent && !sent) return this.mock.fail(this.mock.messageLimitText());
    return this.mock.respond(notSent ? { sent, notSent, message: this.mock.messageLimitText() } : { sent }, 300);
  }

  /** POST /fees/remind-all?month= — every family with something unpaid up to that month. */
  remindAll(month = monthKey()): Observable<RemindResult> {
    if (!environment.useMock) return this.api.post<RemindResult>(`fees/remind-all?month=${month}`);
    const ids = [...new Set(this.mock.snapshot.dues.filter((d) => d.status !== 'Paid' && d.month <= month).map((d) => d.studentId))];
    return this.remind(ids);
  }

  /**
   * POST /payments  { studentId, dueIds, amount, mode, paidOn, note } -> PaymentView (the receipt)
   * The amount is spread over the chosen dues, oldest first; a smaller amount leaves the rest part-paid.
   * The API assigns the receipt number in the same transaction and queues a WhatsApp receipt.
   * Online payments arrive through the Razorpay webhook and create the same Payment row.
   */
  recordPayment(req: RecordPaymentRequest): Observable<PaymentView> {
    if (!environment.useMock) return this.api.post<PaymentView>('payments', req);
    const s = this.mock.snapshot;
    const dues = s.dues.filter((d) => req.dueIds.includes(d.id) && d.studentId === req.studentId && d.status !== 'Paid');
    const owed = dues.reduce((t, d) => t + d.amount - d.paidAmount, 0);
    if (req.amount <= 0) return this.mock.fail('Enter the amount received.');
    if (req.amount > owed) return this.mock.fail(`That's more than the ₹${owed.toLocaleString('en-IN')} due for the ticked fees.`);
    let payment!: Payment;
    this.mock.update((st) => {
      const allocations = this.mock.allocate(dues, req.amount, req.paidOn);
      payment = {
        id: this.mock.id('pay'),
        receiptNo: this.mock.nextReceiptNo(req.paidOn),
        studentId: req.studentId,
        amount: req.amount,
        mode: req.mode,
        paidOn: req.paidOn,
        note: req.note,
        receivedBy: this.auth.user()?.name || st.centre?.ownerName || 'Office',
        allocations,
      };
      st.payments.push(payment);
    });
    const view = toPaymentView(payment, this.mock.snapshot);
    const student = this.mock.snapshot.students.find((x) => x.id === req.studentId);
    if (student) {
      this.mock.update((st) =>
        this.mock.logMessage({
          studentId: student.id,
          recipientName: student.parentName || `${student.name}'s parent`,
          phone: student.parentPhone,
          type: 'Receipt',
          text: receiptText(st.centre?.messageLanguage ?? 'en', {
            org: st.centre?.name ?? '', student: student.name, amount: view.amount, receiptNo: view.receiptNo, balance: view.balanceAfter,
          }),
        }),
      );
    }
    return this.mock.respond(view);
  }

  /** GET /payments/{id} — one receipt. */
  getPayment(id: string): Observable<PaymentView> {
    if (!environment.useMock) return this.api.get<PaymentView>(`payments/${id}`);
    const p = this.mock.snapshot.payments.find((x) => x.id === id);
    return p ? this.mock.respond(toPaymentView(p, this.mock.snapshot)) : this.mock.fail('Receipt not found.');
  }
}

export function toView(d: FeeDue, s: MockState): FeeDueView {
  const st = s.students.find((x) => x.id === d.studentId);
  const b = s.batches.find((x) => x.id === d.batchId);
  return {
    ...d,
    studentName: st?.name ?? 'Unknown',
    batchName: b?.name ?? '',
    daysLate: d.status !== 'Paid' ? daysBetween(d.dueDate, isoDate()) : 0,
    balance: d.amount - d.paidAmount,
  };
}

export function toPaymentView(p: Payment, s: MockState): PaymentView {
  const st = s.students.find((x) => x.id === p.studentId);
  const later = s.payments.filter((x) => x.studentId === p.studentId && (x.paidOn > p.paidOn || (x.paidOn === p.paidOn && x.receiptNo > p.receiptNo)));
  const laterPaid = later.reduce((t, x) => t + x.amount, 0);
  const balanceNow = s.dues.filter((d) => d.studentId === p.studentId).reduce((t, d) => t + d.amount - d.paidAmount, 0);
  return {
    ...p,
    studentName: st?.name ?? 'Unknown',
    batchName: s.batches.find((b) => b.id === st?.batchId)?.name ?? '',
    parentPhone: st?.parentPhone ?? '',
    balanceAfter: balanceNow + laterPaid,
  };
}

export function groupByStudent(dues: FeeDue[], s: MockState): StudentFees[] {
  const map = new Map<string, StudentFees>();
  for (const d of dues) {
    const v = toView(d, s);
    let row = map.get(d.studentId);
    if (!row) {
      row = {
        studentId: d.studentId,
        studentName: v.studentName,
        batchId: d.batchId,
        batchName: v.batchName,
        dues: [],
        pending: 0,
        paid: 0,
        maxDaysLate: 0,
        nextDueDate: null,
      };
      map.set(d.studentId, row);
    }
    row.dues.push(v);
    row.paid += v.paidAmount;
    if (v.status !== 'Paid') {
      row.pending += v.balance;
      row.maxDaysLate = Math.max(row.maxDaysLate, v.daysLate);
      if (!row.nextDueDate || v.dueDate < row.nextDueDate) row.nextDueDate = v.dueDate;
    }
  }
  for (const r of map.values()) r.dues.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.headName.localeCompare(b.headName));
  return [...map.values()];
}
