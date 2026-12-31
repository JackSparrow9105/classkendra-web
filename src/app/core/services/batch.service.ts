import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { MockDb } from '../mock/mock-db';
import { Batch, BatchTeacher } from '../models/models';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';

export type BatchInput = Omit<Batch, 'id'>;

/** Adding sections to a class that had none: the sections, and where each student goes (studentId → section). */
export interface SplitSectionsRequest {
  sections: { section: string; name: string }[];
  assignments: Record<string, string>;
}
export interface SplitSectionsResult {
  batches: Batch[];
  moved: number;
}

/** Batches (coaching) and class-sections (school) share this service and the /batches endpoints. */
@Injectable({ providedIn: 'root' })
export class BatchService {
  private readonly api = inject(ApiService);
  private readonly mock = inject(MockDb);
  private readonly auth = inject(AuthService);

  /** GET /batches — the API returns only a teacher's own classes when a teacher calls it. */
  list(): Observable<Batch[]> {
    if (!environment.useMock) return this.api.get<Batch[]>('batches');
    const user = this.auth.user();
    const rows = this.mock.snapshot.batches
      .filter((b) => user?.role !== 'Teacher' || user.batchIds.includes(b.id))
      .sort(byClassThenName);
    return this.mock.respond(rows, 150);
  }

  /** POST /batches  (schools: one call per section) */
  create(input: BatchInput): Observable<Batch> {
    if (!environment.useMock) return this.api.post<Batch>('batches', input);
    if (this.mock.snapshot.batches.some((b) => b.name.toLowerCase() === input.name.toLowerCase())) {
      return this.mock.fail(`${input.name} already exists.`);
    }
    const batch: Batch = { id: this.mock.id('bat'), ...input };
    this.mock.update((s) => s.batches.push(batch));
    return this.mock.respond(batch);
  }

  /** PUT /batches/{id} */
  update(id: string, input: BatchInput): Observable<Batch> {
    if (!environment.useMock) return this.api.put<Batch>(`batches/${id}`, input);
    const batch: Batch = { id, ...input };
    this.mock.update((s) => (s.batches = s.batches.map((b) => (b.id === id ? batch : b))));
    return this.mock.respond(batch);
  }

  /**
   * POST /batches/{id}/sections — a class without sections ("Class 1") becomes "Class 1 · A", "Class 1 · B"…
   * The first section keeps the class itself; the others get the same fees and teachers. Every student must
   * be given a section.
   */
  splitSections(id: string, req: SplitSectionsRequest): Observable<SplitSectionsResult> {
    if (!environment.useMock) return this.api.post<SplitSectionsResult>(`batches/${id}/sections`, req);
    const s0 = this.mock.snapshot;
    const batch = s0.batches.find((b) => b.id === id);
    if (!batch) return this.mock.fail('That class no longer exists.');
    if (batch.section) return this.mock.fail(`${batch.name} already has a section.`);
    const sections = [...req.sections].sort((a, b) => a.section.localeCompare(b.section));
    if (!sections.length) return this.mock.fail('Pick at least one section.');
    const taken = sections.find((x) => s0.batches.some((b) => b.id !== id && b.name.toLowerCase() === x.name.toLowerCase()));
    if (taken) return this.mock.fail(`${taken.name} already exists.`);
    const students = s0.students.filter((st) => st.batchId === id && st.active);
    const missing = students.filter((st) => !sections.some((x) => x.section === req.assignments[st.id])).length;
    if (missing) return this.mock.fail(`Pick a section for every student (${missing} left).`);

    const created: Batch[] = [];
    let moved = 0;
    this.mock.update((s) => {
      const [first, ...rest] = sections;
      const kept: Batch = { ...batch, section: first!.section, name: first!.name };
      s.batches = s.batches.map((b) => (b.id === id ? kept : b));
      created.push(kept);
      const ids: Record<string, string> = { [first!.section]: id };
      for (const x of rest) {
        const nb: Batch = { ...batch, id: this.mock.id('bat'), section: x.section, name: x.name };
        s.batches.push(nb);
        created.push(nb);
        ids[x.section] = nb.id;
        for (const h of s.heads) if (h.amounts[id] != null) h.amounts[nb.id] = h.amounts[id]!;
        s.staff.forEach((m) => { if (m.batchIds.includes(id)) m.batchIds.push(nb.id); });
      }
      for (const st of s.students) {
        if (st.batchId !== id || !st.active) continue;
        const to = ids[req.assignments[st.id]!]!;
        if (to !== id) { st.batchId = to; moved++; }
      }
    });
    return this.mock.respond({ batches: created, moved });
  }

  /** GET /batches/teachers — every teacher and the batches they have (owner and office staff). */
  teachers(): Observable<BatchTeacher[]> {
    if (!environment.useMock) return this.api.get<BatchTeacher[]>('batches/teachers');
    const rows = this.mock.snapshot.staff
      .filter((m) => m.role === 'Teacher')
      .map(({ id, name, batchIds }) => ({ id, name, batchIds }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return this.mock.respond(rows, 150);
  }

  /** PUT /batches/{id}/teachers — owner only. The teachers' other batches don't change. */
  setTeachers(id: string, teacherIds: string[]): Observable<void> {
    if (!environment.useMock) return this.api.put<void>(`batches/${id}/teachers`, { teacherIds });
    this.mock.update((s) =>
      s.staff.forEach((m) => {
        if (m.role !== 'Teacher') return;
        const others = m.batchIds.filter((b) => b !== id);
        m.batchIds = teacherIds.includes(m.id) ? [...others, id] : others;
      }),
    );
    return this.mock.respond(undefined);
  }

  /** DELETE /batches/{id} — the API should refuse if students are still in it. */
  remove(id: string): Observable<void> {
    if (!environment.useMock) return this.api.delete<void>(`batches/${id}`);
    if (this.mock.snapshot.students.some((s) => s.batchId === id && s.active)) {
      return this.mock.fail('Move the students out first, then delete it.');
    }
    this.mock.update((s) => {
      s.batches = s.batches.filter((b) => b.id !== id);
      for (const h of s.heads) delete h.amounts[id];
      s.staff.forEach((m) => (m.batchIds = m.batchIds.filter((b) => b !== id)));
    });
    return this.mock.respond(undefined);
  }
}

const CLASS_ORDER = ['Nursery', 'LKG', 'UKG'];

/** School classes sort Nursery, LKG, UKG, 1…12 then by section; coaching batches by name. */
function byClassThenName(a: Batch, b: Batch): number {
  if (a.className && b.className) {
    const rank = (c: string) => (CLASS_ORDER.includes(c) ? CLASS_ORDER.indexOf(c) - 10 : Number(c));
    return rank(a.className) - rank(b.className) || (a.section ?? '').localeCompare(b.section ?? '');
  }
  return a.name.localeCompare(b.name);
}
