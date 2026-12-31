/**
 * Client requests with a date: what the pension office wants, and anything
 * asked for once the claim is filed (handover v1.2 ch. 05-18, to-do 85).
 *
 *   client's date   14 days after the request, or five Berlin working days
 *                   before the office's deadline, whichever comes first
 *   r1              day 7; left out when r2 comes first or less than three
 *                   days later
 *   r2              two days before the client's date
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
}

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
 * The date the client is told, and counted with: never after the office's
 * own deadline.
 */
export const clientDateOf = (
  r: Pick<RequestDates, 'dueDate' | 'officeDeadline'>
): IsoDate | null =>
  r.dueDate ? earliest([r.dueDate, r.officeDeadline]) : null;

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

export function dueDatePlan(
  r: RequestDates,
  rules: DueDateRules,
  /** Days before it are staff's already: the next reason counts then. */
  startsOn: IsoDate | null
): ReminderPlan {
  const given = clientDateOf(r);
  const date = given ?? defaultClientDate(r.dayZero, r.officeDeadline, rules);
  const short = daysBetween(r.dayZero, date) < rules.shortWindowDays;
  const reasons = [
    short ? r.dayZero : null,
    // From here on fewer working days are left than staff need.
    r.officeDeadline &&
      addDaysIso(
        workingDaysBefore(r.officeDeadline, rules.officeWorkingDays),
        1
      ),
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
  if (daysBetween(first, last) >= rules.minSpacingDays)
    steps.push({ key: 'r1', on: first });
  if (last > r.dayZero) steps.push({ key: 'r2', on: last });
  return { steps, followUpOn };
}
