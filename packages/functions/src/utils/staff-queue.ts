/**
 * How open staff tasks are grouped, sorted, counted and filtered on Home
 * (handover v1.2 ch. 02, "Queue layout"). Pure.
 */

import { todayBerlin, type IsoDate } from '../services/payout-flow/deadlines';
import { nextBusinessDay, type Closures } from '../services/working-days';
import type { StaffRole } from './staff-roles';
import { can } from './staff-roles';
import {
  STAFF_TASK_TYPE_KEYS,
  berlinClosures,
  lastAlertedDueDate,
  mayOwn,
} from './staff-tasks';

export const QUEUE_GROUPS = ['urgent', 'overdue', 'today', 'upcoming'] as const;
export type QueueGroup = (typeof QUEUE_GROUPS)[number];

export interface QueueFacts {
  id: string;
  priority: string;
  dueDate: IsoDate;
  hardDeadline: IsoDate | null;
  /** ISO time. */
  receivedAt: string;
}

/** The earlier of the internal date and the formal deadline. */
export const nearestDeadline = (
  t: Pick<QueueFacts, 'dueDate' | 'hardDeadline'>
): IsoDate =>
  t.hardDeadline && t.hardDeadline < t.dueDate ? t.hardDeadline : t.dueDate;

/** One group per task: an urgent overdue one is under Urgent only. */
export function queueGroup(
  t: Pick<QueueFacts, 'priority' | 'dueDate' | 'hardDeadline'>,
  today: IsoDate
): QueueGroup {
  if (t.priority === 'urgent') return 'urgent';
  const date = nearestDeadline(t);
  return date < today ? 'overdue' : date === today ? 'today' : 'upcoming';
}

/** Groups in order, nearest deadline first, then the oldest task. */
export function compareQueue(today: IsoDate) {
  const rank = (t: QueueFacts) => QUEUE_GROUPS.indexOf(queueGroup(t, today));
  return (a: QueueFacts, b: QueueFacts): number =>
    rank(a) - rank(b) ||
    nearestDeadline(a).localeCompare(nearestDeadline(b)) ||
    Date.parse(a.receivedAt) - Date.parse(b.receivedAt) ||
    a.id.localeCompare(b.id);
}

/** Calendar days in Berlin since the work arrived. */
export function ageDays(receivedAt: string, today: IsoDate): number {
  const from = todayBerlin(new Date(receivedAt));
  const days = (Date.parse(today) - Date.parse(from)) / 86_400_000;
  return Math.max(0, Math.round(days));
}

export interface QueueCounts extends Record<QueueGroup, number> {
  /** Requires attention today: the first three groups together. */
  current: number;
}

export function countQueue(
  tasks: Pick<QueueFacts, 'priority' | 'dueDate' | 'hardDeadline'>[],
  today: IsoDate
): QueueCounts {
  const n = { urgent: 0, overdue: 0, today: 0, upcoming: 0 };
  for (const t of tasks) n[queueGroup(t, today)] += 1;
  return { ...n, current: n.urgent + n.overdue + n.today };
}

// ----------------------------------------------------------------- filters

interface TypeFilter {
  key: string;
  label: string;
  types: string[];
  managersOnly?: boolean;
}

/**
 * The filters that stand for task types. A type without a filter (a call,
 * "Other task") is under All tasks. A filter whose types do not exist is
 * not offered.
 */
/** Also found under Rejections, as the letter behind them is. */
export const REJECTION_TYPES = ['rejection_review', 'objection_deadline'];

const TYPE_FILTERS: TypeFilter[] = [
  {
    key: 'customer_updates',
    label: 'Customer updates',
    types: ['customer_update', 'client_request'],
  },
  {
    key: 'documents',
    label: 'Documents',
    types: ['correction_review', 'upload_check', 'document_follow_up'],
  },
  {
    key: 'applications',
    label: 'Applications',
    types: [
      'application_review',
      'eligibility_review',
      'identity_change_review',
      'firm_release',
      'application_by_hand',
    ],
  },
  {
    key: 'additional_services',
    label: 'Additional services',
    types: ['additional_service_check'],
  },
  {
    key: 'drv_letters',
    label: 'DRV letters',
    types: [
      'drv_letter',
      'letter_original',
      'letter_action',
      ...REJECTION_TYPES,
    ],
  },
  {
    key: 'payments',
    label: 'Payments',
    types: [
      'payout_alert',
      'provider_details',
      'possible_duplicate',
      'email_backlog',
      'outside_payment',
    ],
  },
  {
    key: 'internal_reviews',
    label: 'Internal reviews',
    types: ['internal_review', 'senior_review'],
    managersOnly: true,
  },
];

export interface FilterFacts {
  type: string;
  isNew: boolean;
  /** Shown to the viewer because they cover for its usual owner. */
  covered: boolean;
  /** The letter behind the task was filed as a rejection. */
  rejection: boolean;
}

/** Every filter a task is found under, besides All tasks. */
export function filtersOf(t: FilterFacts): string[] {
  return [
    ...TYPE_FILTERS.filter((f) => f.types.includes(t.type)).map((f) => f.key),
    ...(t.isNew ? ['new'] : []),
    ...(t.rejection || REJECTION_TYPES.includes(t.type) ? ['rejections'] : []),
    ...(t.covered ? ['cover'] : []),
  ];
}

/** What this role can choose, in order. */
export function queueFilters(
  role: StaffRole,
  types: readonly string[] = STAFF_TASK_TYPE_KEYS
): { key: string; label: string }[] {
  const manager = can(role, 'team.view');
  const byType = (managersOnly: boolean) =>
    TYPE_FILTERS.filter(
      (f) =>
        !!f.managersOnly === managersOnly &&
        (!managersOnly || manager) &&
        f.types.some((t) => types.includes(t) && mayOwn(role, t))
    ).map(({ key, label }) => ({ key, label }));
  return [
    { key: 'all', label: 'All tasks' },
    ...byType(false),
    { key: 'new', label: 'New since your last visit' },
    ...byType(true),
    ...(manager
      ? [
          { key: 'rejections', label: 'Rejections' },
          { key: 'cover', label: 'Cover work' },
        ]
      : []),
  ];
}

// -------------------------------------------------- new since the last visit

export interface ArrivalEvent {
  action: string;
  actorId: string | null;
  toValue: string | null;
  createdAt: Date;
}

/**
 * New to a person: it was created, reopened, given to them (or to the owner
 * they cover for) or put back among the unassigned after `since`, by someone else than themselves.
 * Changes of date, priority or text do not count.
 */
export function isNewTo(
  viewerId: string,
  ownerId: string | null,
  events: ArrivalEvent[],
  since: Date | null
): boolean {
  if (!since) return false;
  return events.some(
    (e) =>
      e.createdAt > since &&
      e.actorId !== viewerId &&
      (['created', 'reopened'].includes(e.action) ||
        (e.action === 'unassigned' && !ownerId) ||
        (['assigned', 'reassigned'].includes(e.action) &&
          !!ownerId &&
          e.toValue === ownerId))
  );
}

// ------------------------------------------------------------ intervention

export type InterventionReason =
  | 'urgent'
  | 'deadline'
  | 'escalated'
  | 'unassigned'
  | 'uncovered';

/** Dates of today that decide what managers have to look at. */
export interface InterventionDays {
  /** The next Berlin working day: a formal deadline up to it is in danger. */
  nextWorkingDay: IsoDate;
  /** The latest due date that counts as overdue too long. */
  lastAlertedDueDate: IsoDate;
}

/** `closures` and `fullDays`: Settings, as for the alert (./staff-tasks). */
export function interventionDays(
  today: IsoDate,
  closures: Closures,
  fullDays: number
): InterventionDays {
  return {
    nextWorkingDay: nextBusinessDay(today, berlinClosures(today, closures)),
    lastAlertedDueDate: lastAlertedDueDate(today, fullDays, closures),
  };
}

/** Why managers see a task on Management; empty: they do not. */
export function interventionReasons(
  t: Pick<QueueFacts, 'priority' | 'dueDate' | 'hardDeadline'> & {
    ownerId: string | null;
    /** Who does it today: the owner or whoever covers; null: nobody. */
    workerId: string | null;
    overdueAlertedAt: Date | string | null;
  },
  days: InterventionDays
): InterventionReason[] {
  const reasons: [InterventionReason, boolean][] = [
    ['urgent', t.priority === 'urgent'],
    ['deadline', !!t.hardDeadline && t.hardDeadline <= days.nextWorkingDay],
    ['escalated', !!t.overdueAlertedAt && t.dueDate <= days.lastAlertedDueDate],
    ['unassigned', !t.ownerId],
    ['uncovered', !!t.ownerId && !t.workerId],
  ];
  return reasons.filter(([, on]) => on).map(([reason]) => reason);
}
