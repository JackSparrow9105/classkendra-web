import { Labels } from '../../core/labels';
import { StaffMember } from '../../core/models/models';

export interface StaffAccess {
  can: string[];
  cannot: string[];
}

/**
 * What each role can do, in plain words, shown before someone is given access.
 * Keep in step with core/guards/guards.ts, the `isOwner()` checks in the pages, and the API's role checks.
 */
export function staffAccess(role: StaffMember['role'], l: Labels, isSchool: boolean, groupNames: string[]): StaffAccess {
  if (role === 'Teacher') {
    return {
      can: [
        `Mark attendance for ${groupNames.join(', ')}`,
        `See those students' names, parent phone numbers and attendance`,
        ...(isSchool ? ['Mark their own attendance and ask for leave, if your plan has staff attendance'] : []),
      ],
      cannot: [
        'See fees, payments or reports',
        'Add or edit students',
        `Open any other ${l.groupLower}`,
        'Change settings or add staff',
      ],
    };
  }
  return {
    can: [
      `See all the money: fees collected, pending and reports`,
      'Take fees, give discounts and cancel payments',
      `Add and edit students, and mark them as left`,
      `Mark attendance and make changes in every ${l.groupLower}`,
      'Send reminders and download Excel files',
    ],
    cannot: [
      'Add, change or remove staff',
      'Change fee amounts, reminder settings, your plan or billing',
      'Restore a cancelled payment',
      'See the activity log or download all your data',
      `Change ${l.orgLower} details or holidays, or promote students`,
    ],
  };
}
