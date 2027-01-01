/**
 * Dates of a refund decision. Pure date arithmetic on ISO calendar dates
 * (YYYY-MM-DD), no time zones involved.
 *
 * Two separate dates (payout spec v1.5, 18 Dec 2026):
 *  - the formal objection deadline. GPR: entered as verified by Vividius,
 *    never calculated from receipt, payment, upload or login. Without a
 *    verified date the client is told to check the decision.
 *  - the requested review date, our own request to the client. First set
 *    from the receipt date (receipt + 1 month - 7 days) and brought up to
 *    date when the payout opens, since funds can arrive much later.
 *
 * bAV keeps the 30 Oct 2026 dates (`reviewDates`), internal only.
 */

export type IsoDate = string;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(d: IsoDate): [number, number, number] {
  const m = ISO.exec(d);
  if (!m) throw new Error(`Invalid date: ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function iso(y: number, m: number, d: number): IsoDate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Same day next month; clamped to the month end (31 Jan → 28/29 Feb). */
export function addOneMonth(date: IsoDate): IsoDate {
  const [y, m, d] = parts(date);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return iso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function addDaysIso(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export const CLIENT_REVIEW_LEAD_DAYS = 7;

export function objectionDeadline(receivedAtFirm: IsoDate): IsoDate {
  return addOneMonth(receivedAtFirm);
}

/** Deadline shown to the client: objection deadline − 7 days. */
export function clientReviewBy(receivedAtFirm: IsoDate): IsoDate {
  return addDaysIso(
    objectionDeadline(receivedAtFirm),
    -CLIENT_REVIEW_LEAD_DAYS
  );
}

export function reviewDates(receivedAtFirm: IsoDate): {
  objectionDeadline: IsoDate;
  clientReviewBy: IsoDate;
} {
  return {
    objectionDeadline: objectionDeadline(receivedAtFirm),
    clientReviewBy: clientReviewBy(receivedAtFirm),
  };
}

/** Days the client gets for the review when the payout opens. */
export const REVIEW_WINDOW_DAYS = 14;

/**
 * Keeps the requested review date 7 days before a verified deadline (on the
 * deadline itself when fewer days are left). A passed deadline no longer
 * limits it: the review stays available.
 */
export function capReviewDate(
  reviewBy: IsoDate,
  deadline: IsoDate | null,
  today: IsoDate
): IsoDate {
  if (!deadline || deadline <= today) return reviewBy;
  const lead = addDaysIso(deadline, -CLIENT_REVIEW_LEAD_DAYS);
  const latest = lead > today ? lead : deadline;
  return reviewBy > latest ? latest : reviewBy;
}

/**
 * The review date when the payout opens: an admin-entered date that is
 * still ahead stays; otherwise at least REVIEW_WINDOW_DAYS from today,
 * within a verified deadline.
 */
export function currentReviewDate(input: {
  today: IsoDate;
  reviewBy: IsoDate;
  setByAdmin: boolean;
  deadline: IsoDate | null;
}): IsoDate {
  const { today, reviewBy, setByAdmin, deadline } = input;
  if (setByAdmin && reviewBy > today) return reviewBy;
  const window = addDaysIso(today, REVIEW_WINDOW_DAYS);
  return capReviewDate(reviewBy > window ? reviewBy : window, deadline, today);
}

export type FormalDeadlineStatus = 'verified' | 'passed' | 'unverified';

export interface FormalDeadline {
  status: FormalDeadlineStatus;
  /** The verified date; null while unverified (an estimate never shows). */
  date: IsoDate | null;
}

/** "Passed" only compares the recorded date; no statement about rights. */
export function formalDeadline(
  d: { objectionDeadline: IsoDate | null; deadlineVerifiedAt: Date | null },
  today: IsoDate
): FormalDeadline {
  if (!d.deadlineVerifiedAt || !d.objectionDeadline)
    return { status: 'unverified', date: null };
  return {
    status: today > d.objectionDeadline ? 'passed' : 'verified',
    date: d.objectionDeadline,
  };
}

/** Why the two verified dates cannot be stored, or null. */
export function verifiedDatesProblem(
  notificationDate: IsoDate | null,
  deadline: IsoDate | null,
  today: IsoDate,
  /** Of the decision the dates are about, once it is known. */
  decisionDate: IsoDate | null = null
): string | null {
  if (!notificationDate || !deadline)
    return 'Enter both the notification date and the formal objection deadline verified by Vividius';
  if (!isIsoDate(notificationDate)) return 'Invalid notification date';
  if (!isIsoDate(deadline)) return 'Invalid objection deadline';
  if (notificationDate > today)
    return 'The notification date cannot be in the future';
  if (decisionDate && notificationDate < decisionDate)
    return `The notification date cannot be before the date of the decision (${decisionDate})`;
  if (deadline <= notificationDate)
    return 'The objection deadline must be after the notification date';
  return null;
}

export function isIsoDate(v: unknown): v is IsoDate {
  if (typeof v !== 'string' || !ISO.test(v)) return false;
  const [y, m, d] = parts(v);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** Today's calendar date in Europe/Berlin. */
export function todayBerlin(now: Date = new Date()): IsoDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
