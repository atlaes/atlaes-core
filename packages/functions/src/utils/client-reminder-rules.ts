/**
 * When a client is reminded of something they still owe, and when a person
 * takes over (handover v1.2 ch. 03: A1002 on days 7, 14 and 28 with a staff
 * task on day 35; other documents on days 3, 7 and 14, task on day 21).
 * Pure, for any kind of request; the sending is in services/client-reminders.
 *
 * All days are calendar days in Berlin, YYYY-MM-DD.
 */
import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';

/** One e-mail of a sequence. `key` is stored: never rename a used one. */
export interface ReminderStep {
  key: string;
  on: IsoDate;
}

/** Steps in time order; `followUpOn` null: no staff task at the end. */
export interface ReminderPlan {
  steps: ReminderStep[];
  followUpOn: IsoDate | null;
}

export interface ReminderDays {
  days: readonly number[];
  followUpDay: number;
}

/** The plan of a sequence counted from the day of the request. */
export function planAfterDays(
  dayZero: IsoDate,
  { days, followUpDay }: ReminderDays
): ReminderPlan {
  return {
    steps: days.map((n, i) => ({
      key: `r${i + 1}`,
      on: addDaysIso(dayZero, n),
    })),
    followUpOn: addDaysIso(dayZero, followUpDay),
  };
}

export interface ItemState {
  /** Keys of the steps already sent, or covered by another e-mail. */
  sent: readonly string[];
  /** "I need more time": the client's date. */
  expectedDate: IsoDate | null;
  /** Staff paused it until this day. */
  pausedUntil: IsoDate | null;
  /** Staff ended a pause early on this day. */
  resumedOn: IsoDate | null;
  /** The staff task was opened; no more automatic e-mails after that. */
  followedUp: boolean;
  /** E-mails that named it so far, its own and those of other items. */
  messages?: number;
  /** A lower limit of its sequence; else MAX_MESSAGES. */
  maxMessages?: number;
}

/** No thing the client owes is named in more e-mails than this. */
export const MAX_MESSAGES = 3;
export const isUsedUp = (
  s: Pick<ItemState, 'messages' | 'maxMessages'>
): boolean =>
  (s.messages ?? 0) >= Math.min(s.maxMessages ?? MAX_MESSAGES, MAX_MESSAGES);

/**
 * A step missed on its day (the e-mail failed, the job did not run) is made
 * up for on the next day, never later: no backlog.
 */
export const LATE_DAYS = 1;

/** Nothing happens before this day; null: no pause. */
export function quietUntil(
  s: Pick<ItemState, 'expectedDate' | 'pausedUntil'>
): IsoDate | null {
  const days = [s.expectedDate, s.pausedUntil].filter((d) => d !== null);
  return days.length ? days.sort()[days.length - 1] : null;
}

export const isQuiet = (
  s: Pick<ItemState, 'expectedDate' | 'pausedUntil'>,
  today: IsoDate
): boolean => (quietUntil(s) ?? '') > today;

/** Steps that can still go out, today or later. */
function openSteps(
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null
): ReminderStep[] {
  if (!startsOn || s.followedUp || isUsedUp(s)) return [];
  const quiet = quietUntil(s);
  const lastSent = plan.steps
    .map((x) => x.key)
    .reduce((last, key, i) => (s.sent.includes(key) ? i : last), -1);
  return plan.steps.filter(
    (step, i) =>
      i > lastSent &&
      step.on >= startsOn &&
      (!quiet || step.on >= quiet) &&
      (!s.resumedOn || step.on >= s.resumedOn) &&
      (!plan.followUpOn || step.on < plan.followUpOn)
  );
}

/**
 * The e-mail due today: the newest step whose day has come. Older ones that
 * were never sent are skipped.
 */
export function dueStep(
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null,
  today: IsoDate
): ReminderStep | null {
  if (isQuiet(s, today)) return null;
  const come = openSteps(plan, s, startsOn).filter((x) => x.on <= today);
  const newest = come[come.length - 1];
  return newest && newest.on >= addDaysIso(today, -LATE_DAYS) ? newest : null;
}

/** Steps so near that today's e-mail, which names the item, covers them. */
export function coveredSteps(
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null,
  today: IsoDate,
  withinDays: number
): ReminderStep[] {
  const until = addDaysIso(today, withinDays);
  return openSteps(plan, s, startsOn).filter(
    (x) => x.on > today && x.on <= until
  );
}

/** The day the staff task opens; null: never, or it was opened already. */
export function followUpDay(
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null
): IsoDate | null {
  if (!startsOn || !plan.followUpOn || s.followedUp) return null;
  const quiet = quietUntil(s);
  const day = quiet && quiet > plan.followUpOn ? quiet : plan.followUpOn;
  // Past its day before the reminders were switched on: staff know it.
  return day < startsOn ? null : day;
}

export const followUpDue = (
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null,
  today: IsoDate
): boolean => {
  const day = followUpDay(plan, s, startsOn);
  return !!day && day <= today;
};

export type NextUp =
  | { what: 'email'; step: string; on: IsoDate }
  | { what: 'task'; on: IsoDate }
  | null;

/** What happens next, for the claim page. */
export function nextUp(
  plan: ReminderPlan,
  s: ItemState,
  startsOn: IsoDate | null,
  today: IsoDate
): NextUp {
  const earliest = addDaysIso(today, -LATE_DAYS);
  const step = openSteps(plan, s, startsOn).find((x) => x.on >= earliest);
  if (step) {
    const on = step.on < today ? today : step.on;
    return { what: 'email', step: step.key, on };
  }
  const day = followUpDay(plan, s, startsOn);
  return day ? { what: 'task', on: day < today ? today : day } : null;
}

/** Whether the client got the current A1002; decides the wording. */
export type FormEvidence = 'none' | 'current' | 'unclear';

/**
 * Only a download the client's browser confirmed, of the certificate as it
 * would be made today, counts. Anything less certain is 'unclear' and gets
 * the neutral wording.
 */
export function formEvidence(
  deliveries: readonly { fingerprint: string; confirmedAt: Date | null }[],
  currentFingerprint: string | null,
  /** The old time stamp: set when the file was made, delivered or not. */
  oldTimestamp: Date | null
): FormEvidence {
  if (
    currentFingerprint &&
    deliveries.some(
      (d) => d.confirmedAt && d.fingerprint === currentFingerprint
    )
  )
    return 'current';
  return deliveries.length || oldTimestamp ? 'unclear' : 'none';
}

export type DocumentStatus =
  | 'Waiting for eligibility'
  | 'Identity confirmation pending'
  | 'Documents needed';

/** The words of the handover for what an ordered claim waits for. */
export function documentStatus(f: {
  /** Ordered early: the identity step is still closed. */
  waiting: boolean;
  identity: boolean;
  documents: boolean;
}): DocumentStatus[] {
  return [
    ...(f.waiting ? (['Waiting for eligibility'] as const) : []),
    ...(f.identity ? (['Identity confirmation pending'] as const) : []),
    ...(f.documents ? (['Documents needed'] as const) : []),
  ];
}
