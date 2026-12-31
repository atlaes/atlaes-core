/**
 * Schedule maths for the client-update engine ("Rules for Karl" →
 * "Schedule (all from submissionDate)"). Pure functions over calendar
 * dates; no clock, no database.
 *
 * One clock: every milestone and interval runs from the submission date —
 * the day the law firm posted the claim. Three, five and six months are
 * calendar months from that date (a month without a matching day → its
 * last day); 28 and 14 days are the maximum update intervals. An office
 * transfer changes nothing.
 */

import { berlinHolidays } from '../../utils/berlin-holidays';

/** ISO calendar date, `YYYY-MM-DD`. All schedule values are of this form. */
export type IsoDate = string;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDate(value: IsoDate): Date {
  const m = ISO_DATE.exec(value);
  if (!m) throw new Error(`Invalid ISO date: ${value}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function toIsoDate(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

const BERLIN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's calendar date in Berlin (due lists follow it, handover ch. 04). */
export function todayIso(now: Date = new Date()): IsoDate {
  return BERLIN_DAY.format(now);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const d = parseIsoDate(date);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}

function daysInMonth(year: number, monthIndex: number): number {
  // Day 0 of the next month is the last day of this month.
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Calendar months forward, clamped to the last day of the target month
 * when the source day does not exist there (31 Jan + 1 → 28/29 Feb,
 * 31 Aug + 3 → 30 Nov).
 */
export function addCalendarMonths(date: IsoDate, months: number): IsoDate {
  const d = parseIsoDate(date);
  const year = d.getUTCFullYear();
  const monthIndex = d.getUTCMonth() + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const day = Math.min(d.getUTCDate(), daysInMonth(targetYear, targetMonth));
  return toIsoDate(new Date(Date.UTC(targetYear, targetMonth, day)));
}

export function diffDays(from: IsoDate, to: IsoDate): number {
  const ms = parseIsoDate(to).getTime() - parseIsoDate(from).getTime();
  return Math.round(ms / 86_400_000);
}

export function isBefore(a: IsoDate, b: IsoDate): boolean {
  return a < b;
}

export function minIso(a: IsoDate, b: IsoDate): IsoDate {
  return a < b ? a : b;
}

export function maxIso(a: IsoDate, b: IsoDate): IsoDate {
  return a > b ? a : b;
}

/** Working days are Monday–Friday (no public-holiday calendar). */
export function isWorkingDay(date: IsoDate): boolean {
  const dow = parseIsoDate(date).getUTCDay();
  return dow >= 1 && dow <= 5;
}

/** The last working day strictly before `date`. */
export function previousWorkingDay(date: IsoDate): IsoDate {
  let d = addDays(date, -1);
  while (!isWorkingDay(d)) d = addDays(d, -1);
  return d;
}

/** The first working day on or after `date`. */
export function nextWorkingDayOnOrAfter(date: IsoDate): IsoDate {
  let d = date;
  while (!isWorkingDay(d)) d = addDays(d, 1);
  return d;
}

/**
 * Monday to Friday, and no public holiday in Berlin. For dates given to
 * clients. Closures of the firm (Settings) do not count here: they never
 * move a promise to a client.
 */
export function isBerlinWorkingDay(date: IsoDate): boolean {
  return (
    isWorkingDay(date) &&
    !berlinHolidays(Number(date.slice(0, 4))).includes(date)
  );
}

/**
 * A suggested client date on a Berlin weekend or holiday moves back to the
 * working day before it. Never used for formal deadlines, office
 * appointments or a date the client has already been given.
 */
export function clientDateOnOrBefore(date: IsoDate): IsoDate {
  let d = date;
  while (!isBerlinWorkingDay(d)) d = addDays(d, -1);
  return d;
}

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------

export const FIRST_UPDATE_DAYS = 28;
export const ROUTINE_INTERVAL_DAYS = 28;
export const FORTNIGHTLY_INTERVAL_DAYS = 14;
export const STATUS_ENQUIRY_MONTHS = 3;
export const WRITTEN_REMINDER_REVIEW_MONTHS = 5;
export const SENIOR_REVIEW_MONTHS = 6;
export const POSTING_DATE_WARNING_DAYS = 7;
/**
 * Funds in but no Bescheid from the law firm this many days after the
 * payment's value date → ops contact the pension office (the letter may
 * be lost, not sent, or something else went wrong). Before that the
 * Bescheid is usually still on its way. Not for GPR escrow cases: those
 * are followed in working days (payout-flow/refund-documents.ts).
 */
export const DECISION_AFTER_FUNDS_GRACE_DAYS = 7;

export interface Milestones {
  submissionDate: IsoDate; // M0 day
  firstUpdateDue: IsoDate; // + 28 days, on a Berlin working day
  statusEnquiryDue: IsoDate; // + 3 calendar months
  writtenReminderReviewDue: IsoDate; // + 5 calendar months
  seniorReviewDue: IsoDate; // + 6 calendar months
  fortnightlyFrom: IsoDate; // + 6 calendar months
}

export function milestones(submissionDate: IsoDate): Milestones {
  return {
    submissionDate,
    firstUpdateDue: initialNextUpdateDue(submissionDate),
    statusEnquiryDue: addCalendarMonths(submissionDate, STATUS_ENQUIRY_MONTHS),
    writtenReminderReviewDue: addCalendarMonths(
      submissionDate,
      WRITTEN_REMINDER_REVIEW_MONTHS
    ),
    seniorReviewDue: addCalendarMonths(submissionDate, SENIOR_REVIEW_MONTHS),
    fortnightlyFrom: addCalendarMonths(submissionDate, SENIOR_REVIEW_MONTHS),
  };
}

/** Whether `asOf` is at or past the six-month mark. */
export function isFortnightlyPhase(
  submissionDate: IsoDate,
  asOf: IsoDate
): boolean {
  return asOf >= milestones(submissionDate).fortnightlyFrom;
}

/**
 * Maximum days between two client updates when one is sent on `sentOn`:
 * 28, or 14 from the six-month mark. At the six-month mark the next update
 * is pulled forward: if a 28-day gap would run past + 6 months, the gap is
 * 14 days so the update is ≤ 14 days after the last substantive one.
 */
export function updateIntervalDays(
  submissionDate: IsoDate,
  sentOn: IsoDate,
  /** A shorter limit (scheduled-choice.ts `intervalLimit`). */
  limit: number | null = null
): number {
  if (limit) return Math.min(limit, updateIntervalDays(submissionDate, sentOn));
  const sixMonths = milestones(submissionDate).fortnightlyFrom;
  if (sentOn >= sixMonths) return FORTNIGHTLY_INTERVAL_DAYS;
  if (addDays(sentOn, ROUTINE_INTERVAL_DAYS) >= sixMonths) {
    return FORTNIGHTLY_INTERVAL_DAYS;
  }
  return ROUTINE_INTERVAL_DAYS;
}

const intervalEnd = (
  submissionDate: IsoDate,
  sentOn: IsoDate,
  limit: number | null
): IsoDate =>
  addDays(sentOn, updateIntervalDays(submissionDate, sentOn, limit));

/**
 * The date suggested for the next update after a send: the end of the
 * interval, or the Berlin working day before it.
 */
export function latestNextUpdate(
  submissionDate: IsoDate,
  sentOn: IsoDate,
  limit: number | null = null
): IsoDate {
  return clientDateOnOrBefore(intervalEnd(submissionDate, sentOn, limit));
}

/** The first client date after M0: submission + 28 days, or just before. */
export function initialNextUpdateDue(submissionDate: IsoDate): IsoDate {
  return clientDateOnOrBefore(plainFirstUpdateDue(submissionDate));
}

/**
 * + 28 days whatever the calendar says: what M0 promised before 30 Dec 2026.
 * A case that carries it keeps it.
 */
export function plainFirstUpdateDue(submissionDate: IsoDate): IsoDate {
  return addDays(submissionDate, FIRST_UPDATE_DAYS);
}

/**
 * The scheduled update staff decided not to send stays away for its period:
 * the next one is written for the regular interval after that day (or after
 * the promised date, if later).
 */
export function dueAfterDiscard(
  submissionDate: IsoDate,
  promised: IsoDate,
  discardedOn: IsoDate,
  limit: number | null = null
): IsoDate {
  return latestNextUpdate(submissionDate, maxIso(promised, discardedOn), limit);
}

/**
 * When the draft has to exist: at least one Berlin working day before the
 * promised date. Returns the calendar day on which the cron creates it.
 */
export function draftReadyDate(dueDate: IsoDate): IsoDate {
  return clientDateOnOrBefore(addDays(dueDate, -1));
}

export function isDraftDue(dueDate: IsoDate, today: IsoDate): boolean {
  return today >= draftReadyDate(dueDate);
}

// ---------------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------------

export type WarningKind =
  | 'customer_update_overdue'
  | 'office_action_overdue'
  | 'posting_date_unconfirmed'
  | 'funds_before_decision'
  | 'office_change_reported'
  | 'next_action_missing'
  | 'update_text_missing';

export interface CaseWarning {
  kind: WarningKind;
  since: IsoDate; // the date the condition became true
  detail: string;
}

export interface OfficeActionForWarnings {
  type: string;
  label: string;
  dueDate: IsoDate;
  status: 'open' | 'done' | 'rescheduled';
  /** The caller's call beside it. */
  plannedCall?: OfficeActionForWarnings | null;
}

export interface CaseForWarnings {
  /** When the completed case was handed to the law firm (release). */
  handoffDate: IsoDate | null;
  submissionDate: IsoDate | null;
  nextClientUpdateDue: IsoDate | null;
  lastClientUpdateSent: IsoDate | null;
  nextOfficeAction: OfficeActionForWarnings | null;
  decisionReceivedAt: IsoDate | null;
  fundsReceivedAt: IsoDate | null;
  stoppedAt: IsoDate | null;
  /** Closed case: the date the client was still promised news by. */
  openPromise?: IsoDate | null;
  /** GPR escrow: a missing Bescheid is on the outstanding-documents list. */
  refundTracked?: boolean;
  /** `updatePrompts` (scheduled-choice.ts). */
  prompts?: { planAction: IsoDate | null; noText: IsoDate | null };
  /** Reported on a call, no transfer recorded (office-reports.ts). */
  reportedOffice?: { office: string; reportedOn: IsoDate } | null;
}

/** What a case manager has to do about a reported move. */
export const officeChangeLabel = (office: string) =>
  `The pension office says the case moved to ${office}: confirm it and record the transfer`;

/**
 * Posting date unconfirmed 7 days after handoff → admin warning. Never
 * backdate: the warning stays until the firm's date arrives.
 */
export function isPostingDateUnconfirmed(
  handoffDate: IsoDate | null,
  submissionDate: IsoDate | null,
  today: IsoDate,
  days = POSTING_DATE_WARNING_DAYS
): boolean {
  if (!handoffDate || submissionDate) return false;
  return today >= addDays(handoffDate, days);
}

export function isCustomerUpdateOverdue(
  nextClientUpdateDue: IsoDate | null,
  today: IsoDate
): boolean {
  return !!nextClientUpdateDue && today > nextClientUpdateDue;
}

export function isOfficeActionOverdue(
  action: OfficeActionForWarnings | null,
  today: IsoDate
): boolean {
  return !!action && action.status !== 'done' && today > action.dueDate;
}

export function isFundsBeforeDecision(
  decisionReceivedAt: IsoDate | null,
  fundsReceivedAt: IsoDate | null
): boolean {
  return !!fundsReceivedAt && !decisionReceivedAt;
}

/** Day ops should contact the pension office about a missing Bescheid. */
export function decisionChaseDate(fundsValueDate: IsoDate): IsoDate {
  return addDays(fundsValueDate, DECISION_AFTER_FUNDS_GRACE_DAYS);
}

/**
 * Funds received, no Bescheid on file and the grace period after the value
 * date is over.
 */
export function isDecisionMissingAfterFunds(
  decisionReceivedAt: IsoDate | null,
  fundsReceivedAt: IsoDate | null,
  today: IsoDate
): boolean {
  return (
    isFundsBeforeDecision(decisionReceivedAt, fundsReceivedAt) &&
    today >= decisionChaseDate(fundsReceivedAt!)
  );
}

/**
 * All admin warnings for a case on `today`. An overdue office action never
 * suppresses the customer warning (both are listed); an unrelated contact
 * never clears the office action (only its own status does).
 */
export function computeWarnings(
  c: CaseForWarnings,
  today: IsoDate,
  /** Settings → law firm: days without a posting. */
  postingDays = POSTING_DATE_WARNING_DAYS
): CaseWarning[] {
  const out: CaseWarning[] = [];
  if (
    isPostingDateUnconfirmed(
      c.handoffDate,
      c.submissionDate,
      today,
      postingDays
    )
  ) {
    out.push({
      kind: 'posting_date_unconfirmed',
      since: addDays(c.handoffDate!, postingDays),
      detail: `Handed to the law firm on ${c.handoffDate}; no posting date confirmed.`,
    });
  }
  if (!c.stoppedAt && isCustomerUpdateOverdue(c.nextClientUpdateDue, today)) {
    out.push({
      kind: 'customer_update_overdue',
      since: addDays(c.nextClientUpdateDue!, 1),
      detail: `Client update promised for ${c.nextClientUpdateDue} has not been sent.`,
    });
  }
  if (isCustomerUpdateOverdue(c.openPromise ?? null, today)) {
    out.push({
      kind: 'customer_update_overdue',
      since: addDays(c.openPromise!, 1),
      detail: `The updates have ended, but the client was promised news by ${c.openPromise}. Write to them, or mark the promise as done.`,
    });
  }
  // The end of the schedule ends its own actions only; one staff entered
  // (an objection deadline, a call the caller planned) warns until done.
  for (const action of [c.nextOfficeAction, c.nextOfficeAction?.plannedCall])
    if (
      action &&
      isOfficeActionOverdue(action, today) &&
      !(c.stoppedAt && isRoutineOfficeAction(action))
    )
      out.push({
        kind: 'office_action_overdue',
        since: addDays(action.dueDate, 1),
        detail: `${action.label} was due on ${action.dueDate}.`,
      });
  if (
    !c.refundTracked &&
    isDecisionMissingAfterFunds(c.decisionReceivedAt, c.fundsReceivedAt, today)
  ) {
    out.push({
      kind: 'funds_before_decision',
      since: decisionChaseDate(c.fundsReceivedAt!),
      detail: `Payment received (value date ${c.fundsReceivedAt}) but no Bescheid from the law firm after ${DECISION_AFTER_FUNDS_GRACE_DAYS} days: contact the pension office (letter lost or not sent?). No decision-review e-mail without a decision.`,
    });
  }
  if (c.prompts?.planAction)
    out.push({
      kind: 'next_action_missing',
      since: c.prompts.planAction,
      detail: `The next client update is due on ${c.nextClientUpdateDue}. After six months it has to name our next step with the pension office and its date, and none is planned: plan one.`,
    });
  if (c.prompts?.noText)
    out.push({
      kind: 'update_text_missing',
      since: draftReadyDate(c.prompts.noText),
      detail: `The client was promised an update by ${c.prompts.noText}, but no standard text fits: a decision or a payment is on file and not settled. Check "Funds received", or write to the client yourself.`,
    });
  if (c.reportedOffice)
    out.push({
      kind: 'office_change_reported',
      since: c.reportedOffice.reportedOn,
      detail: `${officeChangeLabel(c.reportedOffice.office)}. If it did not move, save the current office on the case again.`,
    });
  return out;
}

// ---------------------------------------------------------------------------
// Stage (client account stepper: Preparing / Submitted / Decision / Payout)
// ---------------------------------------------------------------------------

export type CaseStage = 'preparing' | 'submitted' | 'decision' | 'payout';

export function stageFor(c: {
  submissionDate: IsoDate | null;
  decisionReceivedAt: IsoDate | null;
  fundsReceivedAt: IsoDate | null;
}): CaseStage {
  // A later status is shown only when the case supports it: funds without
  // a decision stays at "submitted" until reconciled.
  if (c.decisionReceivedAt && c.fundsReceivedAt) return 'payout';
  if (c.decisionReceivedAt) return 'decision';
  if (c.submissionDate) return 'submitted';
  return 'preparing';
}

/** Whether the waiting sequence is still running for this case. */
export function isSequenceActive(c: {
  submissionDate: IsoDate | null;
  stoppedAt: IsoDate | null;
  /** Closed case or another service: see `updatesOff` (case-columns). */
  off?: boolean;
}): boolean {
  return !!c.submissionDate && !c.stoppedAt && !c.off;
}

// ---------------------------------------------------------------------------
// Office actions the schedule creates
// ---------------------------------------------------------------------------

export interface ScheduledOfficeAction {
  type: 'status_enquiry' | 'written_reminder_review' | 'senior_review';
  label: string;
  dueDate: IsoDate;
}

const SCHEDULED_ACTION_LABELS: Record<ScheduledOfficeAction['type'], string> = {
  status_enquiry:
    'Contact the pension office to check where the application stands',
  written_reminder_review: 'Review whether a written reminder should be sent',
  senior_review: 'Senior review of the case and the follow-up so far',
};

/**
 * An office action the engine set on its own, as opposed to one staff
 * entered. Only these disappear with the schedule; an explicit follow-up
 * stays visible on a closed case.
 */
export function isRoutineOfficeAction(a: {
  type: string;
  label: string;
}): boolean {
  return (
    a.type === 'confirm_receipt_new_office' ||
    SCHEDULED_ACTION_LABELS[a.type as ScheduledOfficeAction['type']] === a.label
  );
}

/** The next schedule-driven office action after `asOf` (none once past + 6). */
export function nextScheduledOfficeAction(
  submissionDate: IsoDate,
  asOf: IsoDate
): ScheduledOfficeAction | null {
  const m = milestones(submissionDate);
  const all: ScheduledOfficeAction[] = [
    {
      type: 'status_enquiry',
      label: SCHEDULED_ACTION_LABELS.status_enquiry,
      dueDate: m.statusEnquiryDue,
    },
    {
      type: 'written_reminder_review',
      label: SCHEDULED_ACTION_LABELS.written_reminder_review,
      dueDate: m.writtenReminderReviewDue,
    },
    {
      type: 'senior_review',
      label: SCHEDULED_ACTION_LABELS.senior_review,
      dueDate: m.seniorReviewDue,
    },
  ];
  return all.find((a) => a.dueDate >= asOf) ?? null;
}

/** Default follow-up after a transfer: confirm receipt at the new office. */
export const TRANSFER_CONFIRM_RECEIPT_DAYS = 14;

export function transferConfirmReceiptDue(contactDate: IsoDate): IsoDate {
  return addDays(contactDate, TRANSFER_CONFIRM_RECEIPT_DAYS);
}

/** Format an ISO date the way the client e-mails print dates (en-GB long). */
export function formatLongDate(date: IsoDate): string {
  return parseIsoDate(date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const MONTH_WORDS = [
  'jan(?:uary|uar)?|jaenner|jänner',
  'feb(?:ruary|ruar)?',
  'mar(?:ch)?|märz|maerz|mrz',
  'apr(?:il)?',
  'may|mai',
  'june?|juni',
  'july?|juli',
  'aug(?:ust)?',
  'sept?(?:ember)?',
  'o[ck]t(?:ober)?',
  'nov(?:ember)?',
  'de[cz](?:ember)?',
];

/**
 * Whether a text names this date in a usual English or German form:
 * "1 December 2026", "December 1st", "1. Dezember", "01.12.2026", "1/12/26",
 * "2026-12-01". `date` is an ISO date or the long English form.
 */
export function mentionsDate(text: string, date: string): boolean {
  const at = new Date(/^\d{4}-/.test(date) ? date : `${date} UTC`);
  if (Number.isNaN(at.getTime())) return text.includes(date);
  const [y, m, d] = [
    at.getUTCFullYear(),
    at.getUTCMonth() + 1,
    at.getUTCDate(),
  ];
  const year = `(?:${y}|${String(y).slice(2)})`;
  const word = `(?:${MONTH_WORDS[m - 1]})\\.?`;
  const day = `0?${d}(?:st|nd|rd|th)?`;
  // Without a year it is this date too; another year is not.
  const rest = `(?!,?\\s*(?!${year}\\b)\\d{4})(?![\\d\\p{L}])`;
  return [
    `${day}\\.?\\s*(?:of\\s+)?${word}${rest}`,
    `${word}\\s*${day}${rest}`,
    `0?${d}\\s*[./-]\\s*0?${m}\\s*[./-]\\s*${year}(?!\\d)`,
    `0?${d}\\.\\s?0?${m}\\.(?!\\s?\\d)`,
    `0?${m}/0?${d}/${year}(?!\\d)`,
    `${y}-0?${m}-0?${d}(?!\\d)`,
  ].some((p) => new RegExp(`(?<![\\d\\p{L}])${p}`, 'iu').test(text));
}
