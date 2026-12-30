/**
 * When the identity step of an order is open (handover v1.2 ch. 03). Pure.
 *
 * It opens `windowDays` calendar days before the earliest filing date. An
 * order placed before that day waits; when the day comes, the client first
 * says whether anything has changed, and a reported change is checked by
 * staff before the certificate can be downloaded.
 *
 * Everything is worked out from the dates, so a new filing date needs no
 * clean-up: what was sent or answered before the current opening day, for
 * another filing date, no longer counts.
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
  /** The Berlin day of the order. */
  orderedOn: IsoDate;
  /** Null: ordered before the waiting step existed; always open. */
  window: WindowFacts | null;
}

export function berlinDay(at: Date): IsoDate {
  return at.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

export const opensOn = (fileFrom: IsoDate, windowDays: number): IsoDate =>
  addDaysIso(fileFrom, -windowDays);

/** Done for this filing date, or since the step opened. */
function stands(
  at: Date | null,
  forFileFrom: IsoDate | null,
  fileFrom: IsoDate,
  open: IsoDate
): boolean {
  return !!at && (forFileFrom === fileFrom || berlinDay(at) >= open);
}

export function isInvited(f: IdentityFacts): boolean {
  if (!f.window || !f.fileFrom) return false;
  return stands(
    f.window.invitedAt,
    f.window.invitedFileFrom,
    f.fileFrom,
    opensOn(f.fileFrom, f.windowDays)
  );
}

/** Ordered before the opening day, so the client had to wait. */
export function isEarlyOrder(f: IdentityFacts): boolean {
  return (
    !!f.window &&
    !!f.fileFrom &&
    f.orderedOn < opensOn(f.fileFrom, f.windowDays)
  );
}

export function identityPhase(f: IdentityFacts): IdentityPhase {
  if (!f.window || !f.fileFrom || !isEarlyOrder(f)) return 'open';
  const open = opensOn(f.fileFrom, f.windowDays);
  const w = f.window;
  const answered = stands(w.answeredAt, w.answeredFileFrom, f.fileFrom, open);
  // Once invited or answered, a shorter setting does not close it again.
  if (f.today < open && !isInvited(f) && !answered) return 'waiting';
  if (!answered) return 'questions';
  return w.changes && !w.checkedAt ? 'review' : 'open';
}

/**
 * The one invitation: to an order that waited, from its opening day until
 * the filing date. Never for an opening day before `startsOn` (null: off),
 * so switching it on writes to nobody whose day has passed.
 */
export function invitationDue(
  f: IdentityFacts,
  startsOn: IsoDate | null
): boolean {
  if (!startsOn || !f.fileFrom || !isEarlyOrder(f) || isInvited(f))
    return false;
  const open = opensOn(f.fileFrom, f.windowDays);
  return (
    open >= startsOn &&
    f.today >= open &&
    f.today <= f.fileFrom &&
    identityPhase(f) === 'questions'
  );
}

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
