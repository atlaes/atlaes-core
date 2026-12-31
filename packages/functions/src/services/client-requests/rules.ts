/**
 * Rules for the requests to a client (handover v1.2 ch. 05 and 06). Pure.
 *
 *   open      the client has to do something
 *   received  the client answered, staff check it
 *   accepted  staff took what came
 *   closed    settled another way, with a reason
 *
 * Accepted and closed requests can be opened again, with a reason; that is
 * the next round of the same request.
 */

/**
 *   correction   asked in the ATLAES check; the check waits for it
 *   drv_request  the pension office wants it (contact log)
 *   evidence     asked by staff, with or without a DRV letter
 * To add a kind: one entry here. What the claim waits for belongs in the
 * service that opens it.
 */
export const REQUEST_KINDS = ['correction', 'drv_request', 'evidence'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const REQUEST_KIND_LABELS: Record<RequestKind, string> = {
  correction: 'Correction (ATLAES check)',
  drv_request: 'Requested by the pension office',
  evidence: 'Information or documents',
};

/** The staff task for what came back. */
export const CHECK_TITLES: Record<RequestKind, string> = {
  correction: 'Check replacement document',
  drv_request: 'Check documents for the pension office',
  evidence: 'Check what the client sent',
};

export type RequestState = 'open' | 'received' | 'accepted' | 'closed';
export const ACTIVE_STATES = ['open', 'received'] as const;
export const isActive = (state: RequestState): boolean =>
  state === 'open' || state === 'received';

/**
 * 'signature': opened by services/document-signing only.
 * 'questions': opened by services/clarifications only.
 * 'children': the V0800 questionnaire, by services/child-raising only.
 */
export type RequestAccepts =
  | 'files'
  | 'text'
  | 'both'
  | 'signature'
  | 'questions'
  | 'children';

export type RequestAction =
  | 'opened'
  | 'uploaded'
  | 'file_removed'
  | 'answered'
  | 'accepted'
  | 'accept_withdrawn'
  | 'forwarded'
  | 'forward_undone'
  | 'closed'
  | 'reopened'
  | 'dates_changed'
  | 'help_asked'
  | 'help_done'
  | 'more_time'
  | 'more_time_done';

export const BUTTON_UPLOAD = 'Upload requested documents';
export const BUTTON_ANSWER = 'Answer';
export const buttonFor = (accepts: RequestAccepts): string =>
  accepts === 'text' ? BUTTON_ANSWER : BUTTON_UPLOAD;

export const LIMITS = {
  title: 200,
  text: 2000,
  part: 200,
  reason: 1000,
  answer: 5000,
  help: 2000,
} as const;

/**
 * "I need more time": days in all per round of a request, counted from the
 * first time the client asked. The handover gives neither a number of days
 * nor how often; Settings hold the number (`client_more_time`).
 */
export const MORE_TIME_MAX_DAYS = 180;

/** Messages the client can add while the same call for help is open. */
export const HELP_MESSAGES_MAX = 10;

type IsoDate = string;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export function isRealDate(value: string): boolean {
  if (!ISO.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

/** The last day a client can choose. `firstAsked`: in this round, if ever. */
export function moreTimeUntil(
  firstAsked: IsoDate | null,
  today: IsoDate,
  maxDays: number = MORE_TIME_MAX_DAYS
): IsoDate {
  const last = new Date(`${firstAsked ?? today}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + maxDays);
  return last.toISOString().slice(0, 10);
}

/** Why this date cannot be taken; null when it can. */
export function moreTimeProblem(
  expected: IsoDate,
  today: IsoDate,
  last: IsoDate = moreTimeUntil(null, today)
): string | null {
  if (!isRealDate(expected)) return 'Please choose a date.';
  if (expected <= today) return 'Please choose a date after today.';
  if (expected > last)
    return 'This date is too far away. Please choose an earlier one.';
  return null;
}

interface Dates {
  state: RequestState;
  dueDate: IsoDate | null;
  officeDeadline: IsoDate | null;
  expectedDate: IsoDate | null;
}

/** The client expects to be later than the office allows: shown in amber. */
export const lateForOffice = (
  r: Pick<Dates, 'officeDeadline' | 'expectedDate'>
): boolean =>
  !!r.officeDeadline && !!r.expectedDate && r.expectedDate > r.officeDeadline;

/**
 * The latest date a client may be given: the office's own deadline, as
 * `officeDeadlinesOf` (services/letter-actions/deadline.ts) works it out.
 * Null: no limit. The one rule for setting a date and for checking it later.
 */
export const latestClientDate = (
  officeDeadline: IsoDate | null
): IsoDate | null => officeDeadline;

/** The office's deadline moved to before the date the client works to. */
export function clientDateTooLate(
  r: Pick<Dates, 'state' | 'dueDate' | 'officeDeadline'>
): boolean {
  const latest = latestClientDate(r.officeDeadline);
  return r.state === 'open' && !!r.dueDate && !!latest && r.dueDate > latest;
}

/**
 * The day from which this request may be chased: the date the client gave,
 * else the client's date. Null: never (nothing to do, or no date).
 * Reminders and follow-up lists use this and nothing else.
 */
export function chaseFrom(
  r: Pick<Dates, 'state' | 'dueDate' | 'expectedDate'>
): IsoDate | null {
  if (r.state !== 'open') return null;
  return r.expectedDate ?? r.dueDate;
}

export const remindersPaused = (
  r: Pick<Dates, 'state' | 'expectedDate'>,
  today: IsoDate
): boolean => r.state === 'open' && !!r.expectedDate && today < r.expectedDate;

/** First what the client still has to do, then what is being checked. */
export function clientOrder<
  T extends { state: RequestState; dueDate: string | null; createdAt: Date },
>(rows: T[]): T[] {
  const far = '9999-12-31';
  return rows
    .filter((r) => isActive(r.state))
    .sort(
      (a, b) =>
        Number(a.state !== 'open') - Number(b.state !== 'open') ||
        (a.dueDate ?? far).localeCompare(b.dueDate ?? far) ||
        a.createdAt.getTime() - b.createdAt.getTime()
    );
}
