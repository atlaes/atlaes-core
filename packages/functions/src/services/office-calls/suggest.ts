/**
 * The follow-up date the call screen proposes (handover v1.2 ch. 04). Pure.
 * Only a proposal: the date the caller saves counts, earlier or later, and
 * no scheduled run changes it.
 */

import { berlinClosures } from '../../utils/staff-tasks';
import {
  addDays,
  latestNextUpdate,
  type IsoDate,
} from '../client-updates/schedule';
import { businessDayN, isBusinessDay, type Closures } from '../working-days';

/** A payment without its decision: ask again after this many working days. */
export const DECISION_FOLLOW_UP_WORKING_DAYS = 5;

export type SuggestionKind =
  | 'retry'
  | 'letter'
  | 'other_call'
  | 'schedule'
  | 'before_update'
  | 'decision'
  | 'none';

export interface Suggestion {
  kind: SuggestionKind;
  /** Null: no further call is needed for now. */
  dueDate: IsoDate | null;
  reason: string;
}

export interface SuggestInput {
  reached: boolean;
  /** Failed tries in a row on this enquiry before this one. */
  failedBefore: number;
  contactDate: IsoDate;
  today: IsoDate;
  /** Another call on this case that stays open. */
  otherCall: IsoDate | null;
  /** The next step the schedule sets on its own, if one is still ahead. */
  scheduled: { label: string; dueDate: IsoDate } | null;
  submissionDate: IsoDate | null;
  /** The date the client was promised news by. */
  promised: IsoDate | null;
  /** Paid, but the decision letter is missing. */
  decisionMissing: boolean;
  /** The last day this person may save (complaint calls); null: no limit. */
  latest?: IsoDate | null;
  /** Closed days in Settings; weekends and Berlin's holidays are added. */
  closures: Closures;
  rules: {
    retryWorkingDays: number;
    daysBeforeClientUpdate: number;
    failedCallsBeforeLetter: number;
  };
}

/** The working day `n` working days before `date`. */
export function workingDaysBefore(
  date: IsoDate,
  n: number,
  closures: Closures
): IsoDate {
  let day = date;
  for (let left = n; left > 0; ) {
    day = addDays(day, -1);
    if (isBusinessDay(day, closures)) left -= 1;
  }
  while (!isBusinessDay(day, closures)) day = addDays(day, -1);
  return day;
}

/** The proposal, never later than the person may save. */
export function suggestFollowUp(i: SuggestInput): Suggestion {
  const proposed = propose(i);
  if (!i.latest || !proposed.dueDate || proposed.dueDate <= i.latest)
    return proposed;
  const closed = berlinClosures(addDays(i.today, -31), i.closures);
  const day = workingDaysBefore(i.latest, 0, closed);
  return {
    ...proposed,
    dueDate: day < i.today ? i.latest : day,
    reason:
      'The latest day for the call after a complaint; a later one needs a manager',
  };
}

function propose(i: SuggestInput): Suggestion {
  const from = i.contactDate > i.today ? i.contactDate : i.today;
  const closed = berlinClosures(addDays(i.contactDate, -31), i.closures);
  const days = (n: number) => (n === 1 ? '1 working day' : `${n} working days`);

  if (!i.reached) {
    const { retryWorkingDays: n } = i.rules;
    const retry = businessDayN(i.contactDate, n, closed);
    const failed = i.failedBefore + 1;
    const letter = failed >= i.rules.failedCallsBeforeLetter;
    return {
      kind: letter ? 'letter' : 'retry',
      // An attempt entered late: not a date that is already over.
      dueDate: retry > i.today ? retry : businessDayN(i.today, 1, closed),
      reason: letter
        ? `Nobody was reached ${failed} ${failed === 1 ? 'time' : 'times'} in a row: a written enquiry may help. Next try ${days(n)} later`
        : `Nobody was reached: try again ${days(n)} later`,
    };
  }
  if (i.otherCall)
    return {
      kind: 'other_call',
      dueDate: null,
      reason: 'Another call is planned on this case and stays as it is',
    };
  if (i.decisionMissing)
    return {
      kind: 'decision',
      dueDate: businessDayN(from, DECISION_FOLLOW_UP_WORKING_DAYS, closed),
      reason: 'The payment arrived, but the decision letter is still missing',
    };
  if (i.scheduled)
    return {
      kind: 'schedule',
      dueDate: null,
      reason: `The schedule goes on: ${i.scheduled.label}`,
    };
  if (!i.submissionDate || !i.promised)
    return {
      kind: 'none',
      dueDate: null,
      reason: 'No client update is scheduled on this case',
    };
  // What was just heard serves the update already promised; the next call is
  // for the one after it.
  const update = latestNextUpdate(
    i.submissionDate,
    i.promised > from ? i.promised : from
  );
  const n = i.rules.daysBeforeClientUpdate;
  const call = workingDaysBefore(update, n, closed);
  return {
    kind: 'before_update',
    dueDate: call > from ? call : businessDayN(from, 1, closed),
    reason: `${days(n)} before the client update after the next one`,
  };
}
