/**
 * Client requests with a date: what the pension office wants, and anything
 * asked for once the claim is filed (handover v1.2 ch. 05-18, to-do 85).
 *
 *   client's date   14 days after the request, or five Berlin working days
 *                   before the office's deadline, whichever comes first
 *   r1              day 7; left out when r2 comes first or less than three
 *                   days later
 *   r2              two days before the client's date
 *   moved date      r2 goes two days before the new date, unless two e-mails
 *                   named the request already: no third one, whatever the date
 *   staff           the day after the client's date; at once when the client
 *                   has fewer than five days, or fewer than five working
 *                   days are left until the office's deadline
 *
 * Pure. The numbers are a setting (`document_reminders.officeRequests`).
 */
import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';
import { isBerlinWorkingDay } from '../services/client-updates/schedule';
import type { ReminderPlan, ReminderStep } from './client-reminder-rules';

/** Stored as the kind of its items and e-mails: never rename. */
export const OFFICE_REQUEST_KIND = 'office_request';

export interface DueDateRules {
  windowDays: number;
  officeWorkingDays: number;
  firstAfterDays: number;
  lastBeforeDays: number;
  minSpacingDays: number;
  shortWindowDays: number;
  followUpAfterDays: number;
}

export interface RequestDates {
  /** The day the request reached the client. */
  dayZero: IsoDate;
  /** Set by staff; null: none was given. */
  dueDate: IsoDate | null;
  officeDeadline: IsoDate | null;
  /** The day staff last moved the client's date after the client had one. */
  movedOn?: IsoDate | null;
  /** An e-mail named an earlier date: only one reminder for the new one. */
  remindedBeforeMove?: boolean;
}

/**
 * Berlin working days before the office's deadline that staff keep for
 * themselves; the default of the setting `officeWorkingDays`.
 */
export const OFFICE_WORKING_DAYS = 5;

/**
 * A request is named in at most this many e-mails, also when staff move the
 * client's date: the new date counts for the personal follow-up.
 */
export const MAX_PER_REQUEST = 2;

const daysBetween = (from: IsoDate, to: IsoDate) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

const earliest = (days: (IsoDate | null)[]): IsoDate | null =>
  days.filter((d): d is IsoDate => !!d).sort()[0] ?? null;

/** `n` Berlin working days before this day. */
export function workingDaysBefore(day: IsoDate, n: number): IsoDate {
  let d = day;
  for (let left = n; left > 0; ) {
    d = addDaysIso(d, -1);
    if (isBerlinWorkingDay(d)) left--;
  }
  return d;
}

/**
 * The date the client was told. It never changes by itself: when the
 * office's deadline moves before it, staff set a new one.
 */
export const clientDateOf = (
  r: Pick<RequestDates, 'dueDate'>
): IsoDate | null => r.dueDate;

/** From this day fewer working days are left than staff need. */
export const officeCheckOn = (
  officeDeadline: IsoDate,
  rules: DueDateRules
): IsoDate =>
  addDaysIso(workingDaysBefore(officeDeadline, rules.officeWorkingDays), 1);

/**
 * How long a pause up to `day` really lasts: never beyond the day staff have
 * to look at the office's deadline (`officeCheckOn`). A deadline that has
 * passed holds nothing back any more: staff decide.
 */
export function pauseUntil(
  day: IsoDate,
  officeDeadline: IsoDate | null,
  rules: DueDateRules,
  today: IsoDate
): IsoDate {
  if (!officeDeadline || officeDeadline < today) return day;
  return earliest([day, officeCheckOn(officeDeadline, rules)])!;
}

/**
 * The same for "open the task again on", as staff chose it on `chosenOn`.
 * Chosen once that day had come, staff know of the deadline: any day before
 * the deadline itself counts.
 */
export function againOnFor(
  day: IsoDate,
  officeDeadline: IsoDate | null,
  rules: DueDateRules,
  chosenOn: IsoDate
): IsoDate {
  const ends = pauseUntil(day, officeDeadline, rules, chosenOn);
  return ends <= chosenOn && officeDeadline && day < officeDeadline
    ? day
    : ends;
}

/** The date for a request made on this day. May lie in the past. */
export const defaultClientDate = (
  askedOn: IsoDate,
  officeDeadline: IsoDate | null,
  rules: DueDateRules
): IsoDate =>
  earliest([
    addDaysIso(askedOn, rules.windowDays),
    officeDeadline &&
      workingDaysBefore(officeDeadline, rules.officeWorkingDays),
  ])!;

/** Whether staff have to look before the client is asked for this date. */
export const needsStaffFirst = (date: IsoDate, today: IsoDate): boolean =>
  date <= today;

/** Since when the client has had this date. */
const dateSince = (r: RequestDates): IsoDate =>
  r.movedOn && r.movedOn > r.dayZero ? r.movedOn : r.dayZero;

export function dueDatePlan(
  r: RequestDates,
  rules: DueDateRules,
  /** Days before it are staff's already: the next reason counts then. */
  startsOn: IsoDate | null
): ReminderPlan {
  const given = clientDateOf(r);
  const from = dateSince(r);
  const date = given ?? defaultClientDate(r.dayZero, r.officeDeadline, rules);
  const short = daysBetween(from, date) < rules.shortWindowDays;
  const reasons = [
    short ? from : null,
    r.officeDeadline && officeCheckOn(r.officeDeadline, rules),
    addDaysIso(date, rules.followUpAfterDays),
  ]
    .filter((d): d is IsoDate => !!d)
    .map((d) => (d < r.dayZero ? r.dayZero : d))
    .sort();
  const followUpOn =
    reasons.find((d) => !startsOn || d >= startsOn) ??
    reasons[reasons.length - 1];
  // Without a date there is nothing to remind of.
  if (short || !given) return { steps: [], followUpOn };
  const first = addDaysIso(r.dayZero, rules.firstAfterDays);
  const last = addDaysIso(date, -rules.lastBeforeDays);
  const steps: ReminderStep[] = [];
  if (
    daysBetween(first, last) >= rules.minSpacingDays &&
    !(r.movedOn && r.remindedBeforeMove)
  )
    steps.push({ key: 'r1', on: first });
  // A step of its own per date, so that a moved date is not taken as
  // reminded of already.
  if (last > from)
    steps.push({ key: r.movedOn ? `r2:${date}` : 'r2', on: last });
  return { steps, followUpOn };
}
