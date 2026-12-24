import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { AdminPaidVia, AdminPlan, AdminSchool, AdminSchoolDetail } from '../models/models';
import { ApiService } from './api.service';

/** ClassKendra admin (/admin): every school's plan. Live API only (no mock mode). */
@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly api = inject(ApiService);

  /** GET /admin/schools?search= */
  schools(search = ''): Observable<AdminSchool[]> {
    return this.api.get<AdminSchool[]>('admin/schools', { search: search || undefined });
  }

  /** GET /admin/schools/{id} — the school and its plan payments. */
  school(id: string): Observable<AdminSchoolDetail> {
    return this.api.get<AdminSchoolDetail>(`admin/schools/${id}`);
  }

  /** GET /admin/plans — every paid plan (schools and coaching). */
  plans(): Observable<AdminPlan[]> {
    return this.api.get<AdminPlan[]>('admin/plans');
  }

  /** POST /admin/schools/{id}/activate — paid outside the app: adds the months after the current paid period. */
  activate(id: string, body: { plan: string; months: number; amount: number; paidVia: AdminPaidVia; note: string }): Observable<AdminSchoolDetail> {
    return this.api.post<AdminSchoolDetail>(`admin/schools/${id}/activate`, body);
  }

  /** POST /admin/schools/{id}/extend-trial { days } */
  extendTrial(id: string, days: number): Observable<AdminSchoolDetail> {
    return this.api.post<AdminSchoolDetail>(`admin/schools/${id}/extend-trial`, { days });
  }
}
