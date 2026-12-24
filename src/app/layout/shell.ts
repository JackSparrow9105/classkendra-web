import { OfflineAttendanceService } from '../core/services/offline-attendance.service';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LabelService } from '../core/labels';
import { AuthService } from '../core/services/auth.service';
import { CentreService } from '../core/services/centre.service';
import { Icon, IconName } from '../shared/icon';
import { TPipe } from '../core/i18n/i18n.service';
import { StudentSearch } from '../shared/student-search';

interface NavItem {
  path: string;
  label: string;
  icon: IconName;
}

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon, TPipe, StudentSearch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
})
export class Shell {
  protected readonly centre = inject(CentreService);
  /** "Plan ends in N days": 0 on the last day and during the grace days. */
  protected planDaysText(): number {
    return Math.max(0, this.centre.planDaysLeft() ?? 0);
  }
  /** Started here so waiting registers are sent from any page. */
  protected readonly outbox = inject(OfflineAttendanceService);
  protected readonly auth = inject(AuthService);
  private readonly labels = inject(LabelService);

  /** Side menu on a computer. Teachers only mark attendance and see their students; owner and office staff get everything. */
  protected readonly sideNav = computed<{ title: string; items: NavItem[] }[]>(() => {
    if (this.auth.isTeacher()) return [{ title: '', items: this.teacherNav }];
    const owner = this.auth.isOwner();
    const only = (show: boolean, item: NavItem) => (show ? [item] : []);
    return [
      { title: 'Every day', items: this.dailyNav },
      {
        title: 'Office',
        items: [
          { path: '/messages', label: 'WhatsApp messages', icon: 'whatsapp' },
          { path: '/batches', label: this.labels.l().groups, icon: 'cap' },
          ...only(owner, { path: '/staff', label: 'Staff', icon: 'user-plus' }),
          { path: '/holidays', label: 'Holidays', icon: 'flag' },
        ],
      },
      {
        title: 'Records',
        items: [
          { path: '/reports', label: 'Reports', icon: 'chart' },
          { path: '/downloads', label: 'Downloads', icon: 'download' },
          { path: '/settings', label: 'Settings', icon: 'settings' },
        ],
      },
    ];
  });

  /** Tabs on a phone. "More" opens Settings, which links to every other page. */
  protected readonly bottomNav = computed<NavItem[]>(() =>
    this.auth.isTeacher() ? this.teacherNav : [...this.dailyNav, { path: '/settings', label: 'More', icon: 'menu' }],
  );

  private readonly dailyNav: NavItem[] = [
    { path: '/dashboard', label: 'Home', icon: 'home' },
    { path: '/fees', label: 'Fees', icon: 'wallet' },
    { path: '/attendance', label: 'Attendance', icon: 'calendar-check' },
    { path: '/students', label: 'Students', icon: 'users' },
  ];
  private readonly teacherNav: NavItem[] = [
    { path: '/home', label: 'Home', icon: 'home' },
    { path: '/attendance', label: 'Attendance', icon: 'calendar-check' },
    { path: '/students', label: 'Students', icon: 'users' },
    { path: '/settings', label: 'Account', icon: 'settings' },
  ];

  constructor() {
    this.centre.load().subscribe();
  }
}
