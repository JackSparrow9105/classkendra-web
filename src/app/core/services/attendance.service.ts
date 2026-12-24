import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { MockDb } from '../mock/mock-db';
import { AttendanceSaved, AttendanceSheet } from '../models/models';
import { absentAlertText } from '../messages/templates';
import { longDate } from '../../shared/format';
import { ApiService } from './api.service';

@Injectable({ providedIn: 'root' })
export class AttendanceService {
  private readonly api = inject(ApiService);
  private readonly mock = inject(MockDb);

  /** Demo mode only: late students, until the page is refreshed. */
  private readonly late = new Map<string, { studentId: string; arrivedAt: string | null }[]>();

  /** GET /attendance/{batchId}?date= */
  get(batchId: string, date: string): Observable<AttendanceSheet> {
    if (!environment.useMock) return this.api.get<AttendanceSheet>(`attendance/${batchId}`, { date });
    const saved = this.mock.snapshot.attendance[`${batchId}|${date}`];
    return this.mock.respond({ batchId, date, absentStudentIds: saved ?? [], saved: !!saved, late: this.late.get(`${batchId}|${date}`) ?? [] }, 150);
  }

  /**
   * POST /attendance/{batchId}  { date, absentStudentIds, lateStudentIds }
   * Absent alerts wait about 15 minutes: a student marked present or late before then causes no message.
   * After that, the parent is told their child is present. Saving again only alerts newly absent students.
   */
  save(batchId: string, date: string, absentStudentIds: string[], lateStudentIds: string[]): Observable<AttendanceSaved> {
    if (!environment.useMock) {
      return this.api.post<AttendanceSaved>(`attendance/${batchId}`, { date, absentStudentIds, lateStudentIds });
    }
    const key = `${batchId}|${date}`;
    const before = this.mock.snapshot.attendance[key] ?? [];
    const newlyAbsent = absentStudentIds.filter((id) => !before.includes(id));
    const alerted = newlyAbsent.length;
    const lateBefore = this.late.get(key) ?? [];
    this.late.set(key, lateStudentIds.map((id) => lateBefore.find((l) => l.studentId === id) ?? { studentId: id, arrivedAt: new Date().toISOString() }));
    this.mock.update((s) => {
      s.attendance[key] = [...absentStudentIds];
      const lang = s.centre?.messageLanguage ?? 'en';
      for (const id of newlyAbsent) {
        const st = s.students.find((x) => x.id === id);
        if (!st) continue;
        this.mock.logMessage({
          studentId: id,
          recipientName: st.parentName || `${st.name}'s parent`,
          phone: st.parentPhone,
          type: 'AbsentAlert',
          text: absentAlertText(lang, { org: s.centre?.name ?? '', student: st.name, date: longDate(date) }),
        });
      }
    });
    return this.mock.respond({ alerted }, 400);
  }
}
