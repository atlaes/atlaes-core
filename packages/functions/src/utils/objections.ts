/**
 * Objections against a rejection by the pension office: outcomes, the
 * decision at the six-month review and the days things are due (launch
 * handover v1.2 ch. 06). Pure.
 */

import {
  addCalendarMonths,
  addDays,
  clientDateOnOrBefore,
  type IsoDate,
} from '../services/client-updates/schedule';

export const OBJECTION_OUTCOMES = [
  'upheld',
  'partly_upheld',
  'rejected',
  'withdrawn',
  'other',
] as const;
export type ObjectionOutcome = (typeof OBJECTION_OUTCOMES)[number];

export const OUTCOME_LABELS: Record<ObjectionOutcome, string> = {
  upheld: 'The pension office agreed',
  partly_upheld: 'The pension office agreed in part',
  rejected: 'The pension office rejected the objection',
  withdrawn: 'The objection was withdrawn',
  other: 'Other outcome',
};

export const REVIEW_DECISIONS = ['enquire', 'wait'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** Counted from the real filing date; no message to the client moves it. */
export const reviewDay = (filedOn: IsoDate, months: number): IsoDate =>
  addCalendarMonths(filedOn, months);

/** What an update sent today promises: the interval, or just before it. */
export const nextPromise = (today: IsoDate, days: number): IsoDate =>
  clientDateOnOrBefore(addDays(today, days));

/**
 * The day the next update is due: what the client was last promised,
 * wherever that was said; without a promise, the interval.
 */
export const updateDueOn = (
  promised: IsoDate | null,
  lastSentOn: IsoDate,
  days: number
): IsoDate =>
  promised && promised >= lastSentOn ? promised : nextPromise(lastSentOn, days);
