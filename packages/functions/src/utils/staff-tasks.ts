/**
 * Task types and who may do what with a task (handover v1.2 ch. 02). Pure.
 *
 * To add a type: one entry here. An automatic type also needs its event
 * and its "still open?" rule in services/staff-tasks/sources.ts.
 */

import type { IsoDate } from '../services/client-updates/schedule';
import {
  businessDayN,
  businessDayOnOrAfter,
  type Closures,
} from '../services/working-days';
import { addDaysIso } from '../services/payout-flow/deadlines';
import { berlinHolidays } from './berlin-holidays';
import { can, type Capability, type StaffRole } from './staff-roles';

interface TaskTypeDef {
  label: string;
  /** What a person needs to own a task of this type. */
  capability: Capability;
  /** Automatic: due this many Berlin working days after receipt. */
  targetWorkingDays: number | null;
}

export const STAFF_TASK_TYPES = {
  // Automatic
  application_review: {
    label: 'Check new application',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  correction_review: {
    label: 'Check replacement document',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  // A file the automatic check could not confirm (services/unchecked-uploads).
  upload_check: {
    label: 'Verify uploaded document',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  // "Has anything changed?" before the A1002 (services/identity-window).
  identity_change_review: {
    label: 'Check changes the client reported',
    capability: 'cases.work',
    targetWorkingDays: 1,
  },
  eligibility_review: {
    label: 'Answer free eligibility review',
    capability: 'cases.work',
    targetWorkingDays: 1,
  },
  drv_letter: {
    label: 'Review DRV letter',
    capability: 'cases.work',
    targetWorkingDays: 1,
  },
  // Without a complete translation (services/drv-letters/original-check.ts).
  letter_original: {
    label: 'Check the German original of a DRV letter',
    capability: 'cases.work',
    targetWorkingDays: 1,
  },
  // One of several actions that follow from a letter, with its own date
  // (services/letter-actions). No target in the handover: two days.
  letter_action: {
    label: 'Follow up an action of a DRV letter',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  // A payment of a case outside the platform; due on the agreed day, and
  // without one on the next working day.
  outside_payment: {
    label: 'Payment handled outside: get the acknowledgement',
    capability: 'cases.work',
    targetWorkingDays: 1,
  },
  // A letter that may reject the claim, and the objection deadline of a
  // rejection (services/drv-rejections): a manager, the same day.
  rejection_review: {
    label: 'Possible rejection by the pension office',
    capability: 'rejections.decide',
    targetWorkingDays: 0,
  },
  objection_deadline: {
    label: 'Objection deadline',
    capability: 'rejections.decide',
    targetWorkingDays: 0,
  },
  // The office named no next step after a complaint (services/complaints).
  complaint_decision: {
    label: 'Decide what follows the complaint',
    capability: 'complaints.decide',
    targetWorkingDays: 0,
  },
  // Who introduced the client is disputed (services/partner-holds.ts). The
  // claim goes on meanwhile. No target in the handover: five days.
  partner_conflict: {
    label: 'Decide on a partner conflict',
    capability: 'partners.manage',
    targetWorkingDays: 5,
  },
  // The client owes something and has not answered for 24 months
  // (services/inactive-orders). No target in the handover: five days.
  inactive_order: {
    label: 'Review inactive order',
    capability: 'inactive_orders.decide',
    targetWorkingDays: 5,
  },
  // Something already went wrong: due the day it is found.
  payout_alert: {
    label: 'Payment check',
    capability: 'cases.work',
    targetWorkingDays: 0,
  },
  // "Details needed" in the SummitFX portal: the payment waits for the answer
  // (services/summitfx-portal/questions.ts).
  provider_details: {
    label: 'Answer SummitFX about a payout',
    capability: 'cases.work',
    targetWorkingDays: 0,
  },
  // Money that waits for a manager. No target in the handover: one day.
  possible_duplicate: {
    label: 'Decide on a possible duplicate payment',
    capability: 'money.approve_difference',
    targetWorkingDays: 1,
  },
  // Payout e-mails that may not have gone out, beyond those with a task of
  // their own (services/payout-emails/stuck.ts).
  email_backlog: {
    label: 'Payout e-mails that may not have gone out',
    capability: 'money.approve_difference',
    targetWorkingDays: 1,
  },
  // Money that waits for a manager, too (services/friend-referrals).
  friend_reward: {
    label: 'Friend referral reward',
    capability: 'friend_rewards.decide',
    targetWorkingDays: 5,
  },
  // A question to a manager (services/staff-tasks/internal-reviews.ts).
  // The handover gives no target: one day, as for the letter it may hold up.
  internal_review: {
    label: 'Internal review',
    capability: 'internal_reviews.answer',
    targetWorkingDays: 1,
  },
  // "I need help" and "I need more time" beside a request to the client.
  client_request: {
    label: 'Client needs help or more time',
    capability: 'customer.contact',
    targetWorkingDays: 0,
  },
  // The reminders did not help, or "I need help" beside the A1002
  // (services/client-reminders).
  document_follow_up: {
    label: 'Follow up on incomplete application',
    capability: 'customer.contact',
    targetWorkingDays: 0,
  },
  // A check of another German pension (services/service-checks): the internal
  // target of ch. 10, never promised to the client.
  additional_service_check: {
    label: 'Check another German pension',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  // Approved GPR claim whose filing date has come: a person releases it
  // (services/staff-tasks/release-ready.ts).
  firm_release: {
    label: 'Release to the law firm',
    capability: 'claims.release',
    targetWorkingDays: 1,
  },
  // Turkish citizens in Türkiye apply on another form than the V0901
  // (services/manual-application). No target in the handover: two days.
  application_by_hand: {
    label: 'Prepare the application by hand',
    capability: 'cases.work',
    targetWorkingDays: 2,
  },
  // Six months without a decision (services/client-updates/senior-review.ts).
  senior_review: {
    label: 'Six-month review',
    capability: 'internal_reviews.answer',
    targetWorkingDays: 1,
  },
  // Due by the response date of the request (services/privacy/requests.ts),
  // not by this number.
  privacy_request: {
    label: 'Privacy request',
    capability: 'privacy.manage',
    targetWorkingDays: 20,
  },
  // An automatic trial run to check (services/privacy/retention.ts).
  retention_review: {
    label: 'Check retention trial run',
    capability: 'privacy.manage',
    targetWorkingDays: 10,
  },
  // Created by a person; a call also by the office action on the claim
  // (services/office-calls/link.ts), with the date of that action.
  pension_office_call: {
    label: 'Call the pension office',
    capability: 'calls.work',
    targetWorkingDays: null,
  },
  customer_update: {
    label: 'Client update',
    capability: 'customer.contact',
    targetWorkingDays: null,
  },
  general: {
    label: 'Other task',
    capability: 'cases.work',
    targetWorkingDays: null,
  },
} as const satisfies Record<string, TaskTypeDef>;

export type StaffTaskType = keyof typeof STAFF_TASK_TYPES;
export const STAFF_TASK_TYPE_KEYS = Object.keys(
  STAFF_TASK_TYPES
) as StaffTaskType[];
export const MANUAL_TASK_TYPES = STAFF_TASK_TYPE_KEYS.filter(
  (t) => STAFF_TASK_TYPES[t].targetWorkingDays === null
);
export const isManualTaskType = (t: string) =>
  (MANUAL_TASK_TYPES as string[]).includes(t);

/** Without an owner these are in the My Work of every manager. */
export const MANAGER_POOL_TYPES: StaffTaskType[] = [
  'possible_duplicate',
  'email_backlog',
  'rejection_review',
  'objection_deadline',
  'complaint_decision',
  'friend_reward',
  'partner_conflict',
  'inactive_order',
];

export const STAFF_TASK_STATUSES = ['open', 'done', 'cancelled'] as const;
export type StaffTaskStatus = (typeof STAFF_TASK_STATUSES)[number];
export const STAFF_TASK_PRIORITIES = ['normal', 'urgent'] as const;
export type StaffTaskPriority = (typeof STAFF_TASK_PRIORITIES)[number];

export type StaffTaskSource =
  | 'claim_review'
  | 'claim_upload'
  | 'claim_identity'
  | 'drv_letter'
  | 'letter_text'
  | 'letter_action'
  | 'drv_rejection'
  | 'complaint'
  | 'drv_objection'
  | 'lead'
  | 'payout_task'
  | 'summitfx_question'
  | 'possible_duplicate'
  | 'email_backlog'
  | 'internal_review'
  | 'client_request'
  | 'clarification'
  | 'client_reminder'
  | 'firm_release'
  | 'manual_application'
  | 'senior_review'
  | 'privacy_request'
  | 'retention_batch'
  | 'office_action'
  | 'outside_handoff'
  | 'service_check'
  | 'friend_reward'
  | 'partner_hold'
  | 'inactive_order';

export type StaffTaskAction =
  | 'created'
  | 'assigned'
  | 'reassigned'
  | 'unassigned'
  | 'due_date_changed'
  | 'priority_changed'
  | 'hard_deadline_changed'
  | 'title_changed'
  | 'detail_changed'
  | 'claim_changed'
  | 'overdue_alerted'
  | 'answer_corrected'
  | 'closed'
  | 'reopened';

export interface TaskViewer {
  id: string;
  role: StaffRole;
}

/** Assignment never adds rights: the owner must be able to do the work. */
export function mayOwn(role: StaffRole, type: string): boolean {
  const def = STAFF_TASK_TYPES[type as StaffTaskType] as
    | TaskTypeDef
    | undefined;
  return !!def && can(role, def.capability);
}

export function maySee(
  viewer: TaskViewer,
  task: { ownerId: string | null; type: string }
): boolean {
  if (can(viewer.role, 'cases.work')) return true;
  // The caller: their own, and those nobody owns, so that none is invisible.
  return (
    (task.ownerId === null || task.ownerId === viewer.id) &&
    mayOwn(viewer.role, task.type)
  );
}

/** Close, reopen, reschedule, set the formal deadline. */
export function mayChange(
  viewer: TaskViewer,
  task: { ownerId: string | null; createdBy: string | null; type: string }
): boolean {
  if (!maySee(viewer, task)) return false;
  return (
    can(viewer.role, 'tasks.manage') ||
    task.ownerId === null ||
    task.ownerId === viewer.id ||
    task.createdBy === viewer.id
  );
}

/** Lower the priority, edit the text: the owner or a manager. */
export function mayEdit(
  viewer: TaskViewer,
  task: { ownerId: string | null; type: string }
): boolean {
  return (
    can(viewer.role, 'cases.work') &&
    (can(viewer.role, 'tasks.manage') || task.ownerId === viewer.id)
  );
}

/** "Allow staff to raise priority": anyone who works on cases. */
export function mayRaise(viewer: TaskViewer): boolean {
  return can(viewer.role, 'cases.work');
}

/** Give it to someone (or take it): never the caller. */
export function mayAssign(
  viewer: TaskViewer,
  task: { ownerId: string | null; createdBy: string | null; type: string }
): boolean {
  return can(viewer.role, 'cases.work') && mayChange(viewer, task);
}

/** `closures` and Berlin's public holidays of that year and the next. */
export function berlinClosures(from: IsoDate, closures: Closures): Closures {
  const year = Number(from.slice(0, 4));
  return new Set([
    ...closures,
    ...berlinHolidays(year),
    ...berlinHolidays(year + 1),
  ]);
}

/**
 * The day after receipt is day 1; 0 = the day itself, if a working day.
 * `closures`: what ops closed in Settings; Berlin's public holidays are
 * always added, for every year. `workingDays`: the target in Settings.
 */
export function taskDueDate(
  type: StaffTaskType,
  receivedOn: IsoDate,
  closures: Closures,
  workingDays: number | null = STAFF_TASK_TYPES[type].targetWorkingDays
): IsoDate {
  const n = workingDays ?? 0;
  const closed = berlinClosures(receivedOn, closures);
  return n > 0
    ? businessDayN(receivedOn, n, closed)
    : businessDayOnOrAfter(receivedOn, closed);
}

/** This day, or the last Berlin working day before it. */
export function taskDayOnOrBefore(day: IsoDate, closures: Closures): IsoDate {
  const at = (back: number) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - back);
    return d.toISOString().slice(0, 10);
  };
  for (let back = 0; back < 14; back++) {
    const d = at(back);
    if (businessDayOnOrAfter(d, berlinClosures(d, closures)) === d) return d;
  }
  return day;
}

/**
 * The morning a manager is alerted: after `fullDays` whole working days on
 * which the task was already overdue. Due Tuesday, overdue Wednesday, one
 * day: Thursday.
 */
export function overdueAlertDay(
  dueDate: IsoDate,
  fullDays: number,
  closures: Closures
): IsoDate {
  return businessDayN(dueDate, fullDays + 1, berlinClosures(dueDate, closures));
}

/** The latest due date a manager is alerted about on `today`. */
export function lastAlertedDueDate(
  today: IsoDate,
  fullDays: number,
  closures: Closures
): IsoDate {
  let day = addDaysIso(today, -1);
  while (overdueAlertDay(day, fullDays, closures) > today)
    day = addDaysIso(day, -1);
  return day;
}
