import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { environment } from '../../../environments/environment';
import { MockDb } from '../../core/mock/mock-db';
import { LabelService } from '../../core/labels';
import { I18nService, TPipe } from '../../core/i18n/i18n.service';
import { InstallService } from '../../core/install.service';
import { AbsentAlertMode, AdmissionNoStyle, AdmissionNumbering, Lang, StaffAttendanceSettings } from '../../core/models/models';
import { PushNotificationsService } from '../../core/services/push-notifications.service';
import { StaffAttendanceService } from '../../core/services/staff-attendance.service';
import { AuthService } from '../../core/services/auth.service';
import { CentreService, logoUrl } from '../../core/services/centre.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { BottomSheet } from '../../shared/bottom-sheet';
import { shrinkImage } from '../../shared/image';
import { BackupEmail } from './backup-email';
import { Icon, IconName } from '../../shared/icon';
import { ToastService } from '../../shared/toast';

interface SettingLink {
  path: string;
  icon: IconName;
  title: string;
  sub: string;
}

@Component({
  selector: 'app-settings',
  imports: [ReactiveFormsModule, RouterLink, Icon, BottomSheet, TPipe, BackupEmail],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class Settings {
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly mock = inject(MockDb);
  protected readonly auth = inject(AuthService);
  protected readonly centre = inject(CentreService);
  protected readonly labels = inject(LabelService);
  protected readonly i18n = inject(I18nService);
  protected readonly installer = inject(InstallService);

  protected readonly user = this.auth.user;
  protected readonly isDemo = environment.useMock;
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly showIosHelp = signal(false);
  protected readonly logoBusy = signal(false);
  protected readonly logoSrc = computed(() => logoUrl(this.centre.centre()?.logoId));

  /** What each role can open from Settings. Teachers only get their account. */
  protected readonly links = computed<SettingLink[]>(() => {
    if (this.auth.isTeacher()) return [];
    const l = this.labels.l();
    const school = this.labels.isSchool();
    const office: SettingLink[] = [
      { path: '/reports', icon: 'chart', title: 'Collection report', sub: 'Monthly collection by class and mode, Excel download' },
      { path: '/messages', icon: 'whatsapp', title: 'WhatsApp messages', sub: 'Every reminder, alert and receipt, and whether it was delivered' },
      { path: '/batches', icon: 'cap', title: l.groups, sub: school ? 'Add classes and sections' : 'Add, rename or change timings' },
      { path: '/fees/setup', icon: 'wallet', title: 'Fees and reminders', sub: 'Fee types, amounts, due date, reminder rules' },
      { path: '/students/import', icon: 'upload', title: 'Import students', sub: 'Upload a list or send us your register' },
      { path: '/holidays', icon: 'calendar-check', title: 'Holidays', sub: 'No absent alerts or fee reminders on these days' },
      { path: '/downloads', icon: 'download', title: 'Download to Excel', sub: 'Day-book, receipts, fees, students — and all your data' },
    ];
    // ClassKendra admin (you): every school's plan.
    const admin: SettingLink[] = this.auth.user()?.isAdmin
      ? [{ path: '/admin', icon: 'crown', title: 'Admin: all schools', sub: 'Activate or extend plans paid by bank, UPI or cash' }]
      : [];
    if (!this.auth.isOwner()) return [...office, ...admin];
    return [
      ...office,
      {
        path: '/promote',
        icon: 'chevron-right',
        title: school ? 'Promote to next class' : 'Move students between batches',
        sub: school ? 'At the start of the new session' : 'Move a whole batch or mark it finished',
      },
      { path: '/staff', icon: 'user-plus', title: 'Staff and teachers', sub: 'Who can sign in and what they can do' },
      { path: '/activity', icon: 'clock', title: 'Activity log', sub: 'Cancelled payments, students who left, waived fees: who and why' },
      { path: '/plans', icon: 'crown', title: 'Plan and billing', sub: 'Trial, plans and message usage' },
      ...admin,
    ];
  });

  protected readonly roleText = computed(() => {
    const r = this.auth.role();
    return r === 'Owner' ? 'Owner' : r === 'Teacher' ? 'Teacher' : 'Office staff';
  });

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    ownerName: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    city: new FormControl('', { nonNullable: true }),
    address: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    phone: new FormControl('', { nonNullable: true, validators: [Validators.pattern(/^\s*\+?[0-9 ()-]{6,20}\s*$/)] }),
  });

  /** Settings → Admission numbers. */
  protected readonly numbering = signal<AdmissionNumbering | null>(null);
  protected readonly admStyle = signal<AdmissionNoStyle>('Session');
  protected readonly admNext = signal('');
  protected readonly admBusy = signal(false);
  protected readonly year = new Date().getFullYear();

  /** Settings → Staff notifications (schools with staff attendance). */
  protected readonly push = inject(PushNotificationsService);
  private readonly staffAtt = inject(StaffAttendanceService);
  protected readonly staffNotify = signal<Pick<StaffAttendanceSettings, 'notifyLeaveRequests' | 'notifyLeaveAnswers' | 'leaveWhatsApp'> | null>(null);

  protected setStaffNotify(key: 'notifyLeaveRequests' | 'notifyLeaveAnswers' | 'leaveWhatsApp', on: boolean): void {
    const n = this.staffNotify();
    if (!n || n[key] === on) return;
    const next = { ...n, [key]: on };
    this.staffNotify.set(next);
    this.staffAtt.saveNotifications(next.notifyLeaveRequests, next.notifyLeaveAnswers, next.leaveWhatsApp).subscribe({
      next: (s) => {
        this.staffNotify.set({ notifyLeaveRequests: s.notifyLeaveRequests, notifyLeaveAnswers: s.notifyLeaveAnswers, leaveWhatsApp: s.leaveWhatsApp });
        this.toast.show('Saved');
      },
      error: (e) => {
        this.staffNotify.set(n);
        this.toast.error(errorMessage(e));
      },
    });
  }

  protected async allowPush(): Promise<void> {
    const ok = await this.push.enable();
    this.toast.show(ok ? 'Notifications are on' : this.push.permission() === 'denied' ? 'Notifications are blocked. Allow them in your browser settings.' : "Couldn't turn on notifications on this phone");
  }

  constructor() {
    this.centre.load().subscribe();
    if (this.auth.isOwner())
      this.staffAtt.status(true).subscribe({
        next: (a) => {
          if (!a.enabled) return;
          this.staffAtt.settings().subscribe({
            next: (s) => this.staffNotify.set({ notifyLeaveRequests: s.notifyLeaveRequests, notifyLeaveAnswers: s.notifyLeaveAnswers, leaveWhatsApp: s.leaveWhatsApp }),
            error: () => undefined,
          });
        },
        error: () => undefined,
      });
    if (this.auth.isOwner()) this.centre.admissionNumbering().subscribe({ next: (n) => this.showNumbering(n), error: () => undefined });
  }

  private showNumbering(n: AdmissionNumbering): void {
    this.numbering.set(n);
    this.admStyle.set(n.style);
    this.admNext.set(String(n.nextNumber));
  }

  protected setAdmNext(el: HTMLInputElement): void {
    const digits = el.value.replace(/\D/g, '').slice(0, 7);
    if (digits !== el.value) el.value = digits;
    this.admNext.set(digits);
  }

  protected saveNumbering(): void {
    const n = this.numbering();
    const next = Number(this.admNext());
    if (!next) {
      this.toast.show('Enter the next admission number');
      return;
    }
    this.admBusy.set(true);
    // Switching style without touching the number: let the server pick (plain numbers continue after the highest in use).
    const sendNext = n && this.admStyle() !== n.style && this.admNext() === String(n.nextNumber) ? undefined : next;
    this.centre.setAdmissionNumbering(this.admStyle(), sendNext).subscribe({
      next: (r) => {
        this.admBusy.set(false);
        this.showNumbering(r);
        this.toast.show(`Next new student gets ${r.example}`);
      },
      error: (e) => {
        this.admBusy.set(false);
        this.toast.error(errorMessage(e));
      },
    });
  }

  protected setAppLang(l: Lang): void {
    this.i18n.set(l);
  }

  protected setMessageLang(l: Lang): void {
    this.centre.setMessageLanguage(l).subscribe(() =>
      this.toast.show(l === 'hi' ? 'Parents will get WhatsApp messages in Hindi' : 'Parents will get WhatsApp messages in English'),
    );
  }

  /** Payment receipts on WhatsApp: on unless the owner turned them off. */
  protected setReceipts(on: boolean): void {
    const c = this.centre.centre();
    if (!c) return;
    this.centre.setMessageSettings(on, c.absentAlerts ?? 'Every').subscribe({
      next: () => this.toast.show(on ? 'Parents will get a WhatsApp receipt for every payment' : 'WhatsApp receipts turned off'),
      error: (e) => this.toast.error(errorMessage(e)),
    });
  }

  /** WhatsApp admission confirmation when a student is added. */
  protected setAdmissionMessages(on: boolean): void {
    const c = this.centre.centre();
    if (!c) return;
    this.centre.setMessageSettings(c.sendReceipts ?? true, c.absentAlerts ?? 'Every', on).subscribe({
      next: () => this.toast.show(on ? 'Parents will get a WhatsApp admission confirmation' : 'Admission confirmations turned off'),
      error: (e) => this.toast.error(errorMessage(e)),
    });
  }

  /** Absent alerts: every absence, only after 2 classes in a row, or off. */
  protected setAbsentAlerts(mode: AbsentAlertMode): void {
    const c = this.centre.centre();
    if (!c) return;
    const msg = {
      Every: 'Parents will get an alert for every absence',
      TwoDays: 'Parents will get an alert when a student misses 2 classes in a row',
      Off: 'Absent alerts turned off',
    }[mode];
    this.centre.setMessageSettings(c.sendReceipts ?? true, mode).subscribe({
      next: () => this.toast.show(msg),
      error: (e) => this.toast.error(errorMessage(e)),
    });
  }

  protected async install(): Promise<void> {
    if (this.installer.canPrompt()) {
      const ok = await this.installer.install();
      if (ok) this.toast.show('ClassKendra added to your home screen');
    } else {
      this.showIosHelp.set(true);
    }
  }

  protected edit(): void {
    const c = this.centre.centre();
    if (!c) return;
    this.form.reset({ name: c.name, ownerName: c.ownerName, city: c.city, address: c.address ?? '', phone: c.phone ?? '' });
    this.error.set('');
    this.editing.set(true);
  }

  protected save(): void {
    const c = this.centre.centre();
    if (!c || this.form.invalid) return;
    this.busy.set(true);
    this.centre
      .save({ ...this.form.getRawValue(), subjects: c.subjects, sizeBand: c.sizeBand, institutionType: c.institutionType })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.editing.set(false);
          this.toast.show(`${this.labels.l().org} details saved`);
        },
        error: (e) => {
          this.busy.set(false);
          this.error.set(errorMessage(e));
        },
      });
  }

  protected async pickLogo(event: Event): Promise<void> {
    const picker = event.target as HTMLInputElement;
    const file = picker.files?.[0];
    picker.value = ''; // so picking the same file again still works
    if (!file) return;
    this.error.set('');
    this.logoBusy.set(true);
    try {
      const image = await shrinkImage(file);
      this.centre.uploadLogo(image).subscribe({
        next: () => {
          this.logoBusy.set(false);
          this.toast.show('Logo saved. New receipts will show it.');
        },
        error: (e) => {
          this.logoBusy.set(false);
          this.error.set(errorMessage(e));
        },
      });
    } catch (e) {
      this.logoBusy.set(false);
      this.error.set(e instanceof Error ? e.message : "The logo couldn't be saved.");
    }
  }

  protected removeLogo(): void {
    if (!confirm('Remove the logo from new receipts? Old receipts keep it.')) return;
    this.logoBusy.set(true);
    this.centre.removeLogo().subscribe({
      next: () => {
        this.logoBusy.set(false);
        this.toast.show('Logo removed');
      },
      error: (e) => {
        this.logoBusy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  protected resetDemo(): void {
    if (!confirm('Delete all demo data and start setup again?')) return;
    this.mock.clearAll();
    this.auth.logout();
    this.router.navigateByUrl('/login');
  }

  /** Teachers only (owner and staff must keep a PIN). */
  protected removePin(): void {
    if (!confirm(this.i18n.t('Turn off the app PIN on your account?'))) return;
    this.auth.removePin().subscribe({
      next: () => this.toast.show(this.i18n.t('App PIN turned off')),
      error: (e) => this.toast.error(errorMessage(e)),
    });
  }

  protected logout(): void {
    this.auth.logout();
    this.router.navigateByUrl('/login');
  }
}
