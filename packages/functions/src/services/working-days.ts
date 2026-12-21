/**
 * Working days for payouts (spec v1.5, 18 Dec 2026): Monday to Friday in
 * Europe/Berlin without the closures ops keep in Settings. The day after
 * an event is day 1. Pure; `closures` come from
 * OpsSettingsService.workingCalendar().
 */

import {
  addDays,
  isWorkingDay as isWeekday,
  type IsoDate,
} from './client-updates/schedule';

export type Closures = ReadonlySet<string>;
export const NO_CLOSURES: Closures = new Set();

export function isBusinessDay(date: IsoDate, closures: Closures): boolean {
  return isWeekday(date) && !closures.has(date);
}

export function businessDayOnOrAfter(date: IsoDate, c: Closures): IsoDate {
  let d = date;
  while (!isBusinessDay(d, c)) d = addDays(d, 1);
  return d;
}

export function nextBusinessDay(date: IsoDate, c: Closures): IsoDate {
  return businessDayOnOrAfter(addDays(date, 1), c);
}

/** The date of working day `n` after `start` (n = 0: `start` itself). */
export function businessDayN(start: IsoDate, n: number, c: Closures): IsoDate {
  let d = start;
  for (let i = 0; i < n; i++) d = nextBusinessDay(d, c);
  return d;
}

/**
 * Which working day it is, counted from `start`: the next working day is
 * day 1. On a weekend or closure the last working day still counts.
 */
export function businessDaysElapsed(
  start: IsoDate,
  today: IsoDate,
  c: Closures
): number {
  let n = 0;
  let d = nextBusinessDay(start, c);
  while (d <= today) {
    n += 1;
    d = nextBusinessDay(d, c);
  }
  return n;
}
