/**
 * When the identity step of an order is open (handover v1.2 ch. 03). Pure.
 *
 * It opens `windowDays` calendar days before the earliest filing date. An
 * order placed before that day waits; when the day comes, the client first
 * says whether anything has changed, and a reported change is checked by
 * staff before the certificate can be downloaded.
 *
 * That an order had to wait is stored with it, so a new number of days or
 * an earlier date does not let it skip the questions. The rest is worked out
 * from the dates, so a new filing date needs no clean-up: what was sent or
 * answered before the current opening day, for another filing date, no
 * longer counts.
 */

import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';

export const IDENTITY_WINDOW_DAYS = 45;

export type IdentityPhase =
  /** Before the opening day: no form, no upload. */
  | 'waiting'
  /** Open, but "Has anything changed?" is not answered yet. */
  | 'questions'
  /** The client reported a change; staff check it. */
  | 'review'
  | 'open';

export interface IdentityChanges {
  residence: boolean;
  citizenship: boolean;
  work: boolean;
  note?: string | null;
}

export interface WindowFacts {
  /** Its opening day was still to come, at the order or a new date. */
  waited: boolean;
  invitedAt: Date | null;
  invitedFileFrom: IsoDate | null;
  answeredAt: Date | null;
  answeredFileFrom: IsoDate | null;
  changes: IdentityChanges | null;
  checkedAt: Date | null;
}

export interface IdentityFacts {
  today: IsoDate;
  windowDays: number;
  /** The current earliest filing date; null: it can be filed at once. */
  fileFrom: IsoDate | null;
  /** Null: ordered before the waiting step existed; always open. */
  window: WindowFacts | null;
}

export function berlinDay(at: Date): IsoDate {
  return at.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

export const opensOn = (fileFrom: IsoDate, windowDays: number): IsoDate =>
  addDaysIso(fileFrom, -windowDays);

/** The opening day of this filing date is still to come. */
export const mustWait = (
  fileFrom: IsoDate | null,
  windowDays: number,
  today: IsoDate
): boolean => !!fileFrom && today < opensOn(fileFrom, windowDays);

/** Done for this filing date, or since its step opened. */
function stands(
  f: IdentityFacts,
  at: Date | null,
  forFileFrom: IsoDate | null
): boolean {
  if (!at) return false;
  return (
    !f.fileFrom ||
    forFileFrom === f.fileFrom ||
    berlinDay(at) >= opensOn(f.fileFrom, f.windowDays)
  );
}

export const isInvited = (f: IdentityFacts): boolean =>
  !!f.window && stands(f, f.window.invitedAt, f.window.invitedFileFrom);

export function identityPhase(f: IdentityFacts): IdentityPhase {
  const w = f.window;
  if (!w) return 'open';
  // First, whatever the filing date is by now: staff have not checked it.
  if (w.changes && !w.checkedAt) return 'review';
  if (!w.waited || stands(f, w.answeredAt, w.answeredFileFrom)) return 'open';
  // Once invited, a shorter setting does not close it again.
  return mustWait(f.fileFrom, f.windowDays, f.today) && !isInvited(f)
    ? 'waiting'
    : 'questions';
}

/**
 * The one invitation: to an order that waited, once its step is open and
 * nobody has answered. Off until `startsOn`; from then on also to those
 * whose opening day has passed meanwhile.
 */
export const invitationDue = (
  f: IdentityFacts,
  startsOn: IsoDate | null
): boolean =>
  !!startsOn &&
  f.today >= startsOn &&
  identityPhase(f) === 'questions' &&
  !isInvited(f);

/** The waiting screen may promise the e-mail for this opening day. */
export const invitationPromised = (
  contactOn: IsoDate,
  startsOn: IsoDate | null
): boolean => !!startsOn && startsOn <= contactOn;

/** "Your waiting period ends in March 2027": the month before the filing date. */
export function waitingEnds(fileFrom: IsoDate): string {
  return new Date(`${addDaysIso(fileFrom, -1)}T00:00:00Z`).toLocaleDateString(
    'en-GB',
    { month: 'long', year: 'numeric', timeZone: 'UTC' }
  );
}

export function anyChange(c: IdentityChanges): boolean {
  return c.residence || c.citizenship || c.work;
}
