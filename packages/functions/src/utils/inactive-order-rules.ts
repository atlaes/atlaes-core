/**
 * When an order counts as inactive (launch handover ch. 03 "Inactive
 * orders", task 144): the client owes something and has not answered for 24
 * months although reminders went out. Pure; the facts are read in
 * services/inactive-orders/facts.ts. Elapsed time never ends an order.
 *
 * All days are calendar days in Berlin, YYYY-MM-DD.
 */
import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';
import { addMonthsIso } from './retention-rules';

export const INACTIVE_MONTHS = 24;

/** 'answered': the client moved again; 'ended': the claim ended. */
export type ReviewState = 'open' | 'answered' | 'ended' | 'decided';
export const INACTIVE_DECISIONS = ['continue', 'end'] as const;
export type InactiveDecision = (typeof INACTIVE_DECISIONS)[number];

export interface Owed {
  subjectKey: string;
  /** For staff. */
  label: string;
  /** The day the client could first act on it. */
  since: IsoDate;
  /** The date the client was given. */
  dueDate: IsoDate | null;
  /** The client's own date ("I need more time"). */
  expectedDate: IsoDate | null;
}

/** The client was not the one everybody waited for. `to` null: still so. */
export interface Stop {
  from: IsoDate;
  /** The first day that counts again. */
  to: IsoDate | null;
}

/** An e-mail counts only for what it named. */
export interface Reminder {
  subjectKey: string;
  on: IsoDate;
}

export interface InactiveFacts {
  /** What the client owes today; empty: nothing. */
  owed: Owed[];
  lastAnswerOn: IsoDate | null;
  /** The claim was reopened, or a manager let the order go on. */
  restartsOn: IsoDate | null;
  stops: Stop[];
  /** E-mails about what is still owed that the mail service took. */
  reminders: Reminder[];
  /** Why it stands still today, for staff. */
  standsStill: string | null;
}

export type InactiveState =
  /** The period is not over. */
  | 'counting'
  /** Over, but a hold, a pause or a date ahead comes first. */
  | 'stopped'
  /** Over, but no reminder since the count began: a person decides. */
  | 'no_reminder'
  | 'due';

export interface InactiveCheck {
  state: InactiveState;
  /** The day of the item that sets the clock. */
  owedSince: IsoDate;
  /** That day, or a later answer, own date or reopening. */
  countedFrom: IsoDate;
  /** The same for what is owed the longest, whatever sets the clock. */
  firstCountedFrom: IsoDate;
  /** Days that do not count. */
  stoppedDays: number;
  dueOn: IsoDate;
  /** Reminders of that item since `countedFrom`. */
  reminders: IsoDate[];
  standsStill: string | null;
}

const max = (days: (IsoDate | null)[]): IsoDate =>
  days.reduce<IsoDate>((a, b) => (b && b > a ? b : a), '');
const dayCount = (from: IsoDate, to: IsoDate) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Days of the stops between the two days, each counted once. */
export function stoppedDays(
  stops: Stop[],
  from: IsoDate,
  until: IsoDate
): number {
  let days = 0;
  let counted = from;
  for (const s of [...stops].sort((a, b) => a.from.localeCompare(b.from))) {
    const start = s.from > counted ? s.from : counted;
    const end = s.to && s.to < until ? s.to : until;
    if (end <= start) continue;
    days += dayCount(start, end);
    counted = end;
  }
  return days;
}

/**
 * Null: the client owes nothing. Every item has its own period and its own
 * reminders; the first one that is due opens the review.
 */
export function checkInactive(
  f: InactiveFacts,
  months: number,
  today: IsoDate
): InactiveCheck | null {
  if (!f.owed.length) return null;
  // The client asked for more time: until their day nobody waits for them.
  const ownDates = f.owed.map((o) => o.expectedDate);
  const ahead = max([...ownDates, ...f.owed.map((o) => o.dueDate)]);
  const standsStill =
    f.standsStill ??
    (ahead > today ? `The client has time until ${ahead}` : null);
  const items = [...f.owed]
    .sort((a, b) => a.since.localeCompare(b.since))
    .map((o) => {
      const countedFrom = max([
        o.since,
        f.lastAnswerOn,
        f.restartsOn,
        ...ownDates.filter((d) => !!d && d <= today),
      ]);
      const stopped = stoppedDays(f.stops, countedFrom, today);
      const dueOn = addDaysIso(addMonthsIso(countedFrom, months), stopped);
      const reminders = f.reminders
        .filter((r) => r.subjectKey === o.subjectKey && r.on >= countedFrom)
        .map((r) => r.on)
        .sort();
      const state: InactiveState =
        today < dueOn
          ? 'counting'
          : standsStill
            ? 'stopped'
            : reminders.length
              ? 'due'
              : 'no_reminder';
      return {
        state,
        owedSince: o.since,
        countedFrom,
        stoppedDays: stopped,
        dueOn,
        reminders,
        standsStill,
      };
    });
  return {
    ...(items.find((i) => i.state === 'due') ?? items[0]),
    firstCountedFrom: items[0].countedFrom,
  };
}

/** The client answered, the claim was reopened, or nothing is owed. */
export const hasMoved = (
  opened: { countedFrom: IsoDate },
  now: Pick<InactiveCheck, 'firstCountedFrom'> | null
): boolean => !now || now.firstCountedFrom > opened.countedFrom;

/**
 * Whether the next period can open a new review. A decision that the order
 * goes on starts one; a decision to end stands until the client moves.
 */
export const mayOpenAgain = (
  review: {
    state: ReviewState;
    decision: InactiveDecision | null;
    countedFrom: IsoDate;
  },
  now: Pick<InactiveCheck, 'firstCountedFrom'>
): boolean =>
  review.state !== 'open' &&
  (review.state !== 'decided' ||
    review.decision === 'continue' ||
    hasMoved(review, now));

export interface DecisionInput {
  decision: InactiveDecision;
  reason: string;
  effectiveOn: IsoDate | null;
  termsBasis: string | null;
}

/** What is missing, in words for the manager; null: it can be recorded. */
export function decisionProblem(
  d: DecisionInput,
  today: IsoDate
): string | null {
  if (d.reason.trim().length < 3) return 'Give the reason';
  if (d.effectiveOn && d.effectiveOn < today)
    return 'The effective date cannot be in the past';
  if (d.decision !== 'end') return null;
  if (!d.effectiveOn) return 'Enter the date the ending takes effect';
  if ((d.termsBasis ?? '').trim().length < 3)
    return 'Enter the clause of the terms that allows it. Elapsed time alone never ends an order.';
  return null;
}
