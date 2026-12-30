/**
 * Which days the bank statements of a firm cover, and whether a new one is
 * due (handover v1.2 ch. 07). Pure; used by Funds received and meant for
 * the law-firm counters ("Bank activity covered through").
 *
 * When the last upload was and what period the files cover are two facts:
 * an old file uploaded today covers no new day. A gap is one or more Berlin
 * working days between two statements that no statement covers. Without a
 * stated period a file covers its first to its last booking, so a quiet day
 * at its edge looks like a gap until staff confirm the period. No file covers
 * a day after its upload, and a value date is no day of activity: a payment
 * booked today can be valued weeks ago.
 */

import { berlinHolidays } from '../../utils/berlin-holidays';

/** ISO dates, both included. */
export interface Period {
  from: string;
  to: string;
}

export interface Coverage {
  /** First and last day any statement covers. */
  from: string | null;
  through: string | null;
  /** Last day up to which no working day is missing. */
  unbrokenThrough: string | null;
  gaps: Period[];
}

const DAY = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

export function isBerlinWorkingDay(day: string): boolean {
  const weekday = new Date(day).getUTCDay();
  return (
    weekday !== 0 &&
    weekday !== 6 &&
    !berlinHolidays(Number(day.slice(0, 4))).includes(day)
  );
}

/** The part of the period from its first to its last working day. */
function workingPart({ from, to }: Period): Period | null {
  while (from <= to && !isBerlinWorkingDay(from)) from = addDays(from, 1);
  while (from <= to && !isBerlinWorkingDay(to)) to = addDays(to, -1);
  return from <= to ? { from, to } : null;
}

export function statementCoverage(periods: Period[]): Coverage {
  const sorted = periods
    .filter((p) => p.from <= p.to)
    .sort((a, b) => a.from.localeCompare(b.from));
  if (!sorted.length)
    return { from: null, through: null, unbrokenThrough: null, gaps: [] };
  const gaps: Period[] = [];
  let through = sorted[0].to;
  let unbroken: string | null = null;
  for (const p of sorted.slice(1)) {
    const gap =
      p.from > through
        ? workingPart({ from: addDays(through, 1), to: addDays(p.from, -1) })
        : null;
    if (gap) {
      gaps.push(gap);
      unbroken ??= through;
    }
    if (p.to > through) through = p.to;
  }
  return {
    from: sorted[0].from,
    through,
    unbrokenThrough: unbroken ?? through,
    gaps,
  };
}

/** Calendar days between two ISO dates. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/**
 * Due on the day the limit is reached. A firm that never uploaded one is
 * not overdue: there is no date to count from.
 */
export function statementOverdue(
  lastUpload: string | null,
  today: string,
  days: number
): { days: number; overdue: boolean } | null {
  if (!lastUpload) return null;
  const since = daysBetween(lastUpload, today);
  return { days: since, overdue: since >= days };
}

/** The period without the days after the upload; null if nothing is left. */
export const untilUpload = (
  p: Period | null,
  uploadDay: string
): Period | null =>
  p && p.from <= uploadDay
    ? { from: p.from, to: p.to < uploadDay ? p.to : uploadDay }
    : null;

/**
 * First to last booking of a file. By the booking dates; by the value dates
 * only when the file has no booking dates at all.
 */
export function rowPeriod(
  rows: { bookingDate: string | null; valueDate: string | null }[],
  uploadDay: string
): Period | null {
  const known = (days: (string | null)[]) =>
    days.filter((d): d is string => !!d);
  const booked = known(rows.map((r) => r.bookingDate));
  const days = (booked.length ? booked : known(rows.map((r) => r.valueDate)))
    .filter((d) => d <= uploadDay)
    .sort();
  return days.length ? { from: days[0], to: days[days.length - 1] } : null;
}

const DATE = String.raw`(\d{1,2})\.(\d{1,2})\.(\d{4})`;
const STATED = new RegExp(
  String.raw`(?:zeitraum|period|vom|von)\b.*?${DATE}\D+?${DATE}`,
  'i'
);

/**
 * The period a file states above its table ("Zeitraum: 01.12.2026 -
 * 15.12.2026"). Only believed when it holds every row, and only up to the day
 * of the upload.
 */
export function statedPeriod(
  head: string[],
  rows: Period | null,
  uploadDay: string
): Period | null {
  for (const text of head) {
    const m = STATED.exec(text);
    if (!m) continue;
    const iso = (d: string, mo: string, y: string) =>
      `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const p = { from: iso(m[1], m[2], m[3]), to: iso(m[4], m[5], m[6]) };
    if (Number.isNaN(Date.parse(p.from)) || Number.isNaN(Date.parse(p.to)))
      continue;
    if (p.from <= p.to && (!rows || (p.from <= rows.from && rows.to <= p.to)))
      return untilUpload(p, uploadDay);
  }
  return null;
}
