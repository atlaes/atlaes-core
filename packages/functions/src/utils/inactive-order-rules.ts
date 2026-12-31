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

export interface InactiveFacts {
  /** What the client owes today; empty: nothing. */
  owed: Owed[];
  lastAnswerOn: IsoDate | null;
  stops: Stop[];
  /** Days of e-mails about what is still owed that the mail service took. */
  reminders: IsoDate[];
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
  /** The earliest day of what is owed today. */
  owedSince: IsoDate;
  /** That day, or the client's last answer or own date after it. */
  countedFrom: IsoDate;
  /** Days that do not count. */
  stoppedDays: number;
  dueOn: IsoDate;
  /** Reminders since `countedFrom`. */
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

/** Null: the client owes nothing. */
export function checkInactive(
  f: InactiveFacts,
  months: number,
  today: IsoDate
): InactiveCheck | null {
  if (!f.owed.length) return null;
  const owedSince = f.owed.map((o) => o.since).sort()[0];
  // The client asked for more time: until their day nobody waits for them.
  const ownDates = f.owed.map((o) => o.expectedDate);
  const countedFrom = max([
    owedSince,
    f.lastAnswerOn,
    ...ownDates.filter((d) => !!d && d <= today),
  ]);
  const stopped = stoppedDays(f.stops, countedFrom, today);
  const dueOn = addDaysIso(addMonthsIso(countedFrom, months), stopped);
  const ahead = max([...ownDates, ...f.owed.map((o) => o.dueDate)]);
  const standsStill =
    f.standsStill ??
    (ahead > today ? `The client has time until ${ahead}` : null);
  const reminders = f.reminders.filter((d) => d >= countedFrom).sort();
  return {
    state:
      today < dueOn
        ? 'counting'
        : standsStill
          ? 'stopped'
          : reminders.length
            ? 'due'
            : 'no_reminder',
    owedSince,
    countedFrom,
    stoppedDays: stopped,
    dueOn,
    reminders,
    standsStill,
  };
}

/** The client answered, or what was owed then is settled. */
export const hasMoved = (
  opened: { countedFrom: IsoDate },
  now: InactiveCheck | null
): boolean => !now || now.countedFrom > opened.countedFrom;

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
