/**
 * Reporting periods of the management figures (launch handover ch. 12,
 * "Lead attribution and comparisons"): Monday-start weeks, calendar months
 * and calendar quarters in Berlin, each up to now, against the same elapsed
 * window of the period before. Pure.
 *
 * A bound is Berlin wall-clock time without a zone, `2026-12-29T15:00:00`:
 * two of them compare as strings, and the same local time stays the same
 * local time across the change of the clocks.
 */

import {
  addDaysIso,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';

export const PERIOD_KINDS = ['week', 'month', 'quarter'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

/** `2026-12-29T15:00:00` in Berlin. */
export type LocalTime = string;

/** From inclusive, to exclusive. */
export interface Window {
  from: LocalTime;
  to: LocalTime;
}

export interface Period {
  kind: PeriodKind;
  /** First and last calendar day of the whole period. */
  firstDay: IsoDate;
  lastDay: IsoDate;
  /** The period is still running: the figures go up to `observedAt`. */
  running: boolean;
  current: Window;
  previous: Window;
}

const berlinTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function berlinLocal(at: Date): LocalTime {
  return `${todayBerlin(at)}T${berlinTime.format(at)}`;
}

const midnight = (day: IsoDate): LocalTime => `${day}T00:00:00`;
const dayNumber = (day: IsoDate) =>
  Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

const firstOfMonth = (year: number, month0: number): IsoDate =>
  new Date(Date.UTC(year, month0, 1)).toISOString().slice(0, 10);

/** First day of the period this day is in. */
export function startOf(kind: PeriodKind, day: IsoDate): IsoDate {
  const [year, month] = day.split('-').map(Number);
  if (kind === 'month') return firstOfMonth(year, month - 1);
  if (kind === 'quarter')
    return firstOfMonth(year, Math.floor((month - 1) / 3) * 3);
  // 1 January 1970 was a Thursday.
  return addDaysIso(day, -((dayNumber(day) + 3) % 7));
}

/** First day of the period after (1) or before (-1) the one starting here. */
export function shift(kind: PeriodKind, start: IsoDate, by: 1 | -1): IsoDate {
  if (kind === 'week') return addDaysIso(start, 7 * by);
  const [year, month] = start.split('-').map(Number);
  return firstOfMonth(year, month - 1 + (kind === 'month' ? 1 : 3) * by);
}

/** The period `day` is in, seen at `now`. */
export function resolvePeriod(
  kind: PeriodKind,
  day: IsoDate,
  now: Date
): Period {
  const start = startOf(kind, day);
  const end = shift(kind, start, 1);
  const before = shift(kind, start, -1);
  const local = berlinLocal(now);
  const running = local < midnight(end);
  // The same number of days and the same time after the start.
  const elapsed = local.slice(0, 10);
  const same = `${addDaysIso(before, dayNumber(elapsed) - dayNumber(start))}${local.slice(10)}`;
  const cap = midnight(start);
  return {
    kind,
    firstDay: start,
    lastDay: addDaysIso(end, -1),
    running,
    current: { from: midnight(start), to: running ? local : midnight(end) },
    previous: {
      from: midnight(before),
      to: running && same < cap ? same : cap,
    },
  };
}

export const within = (at: LocalTime, w: Window) => at >= w.from && at < w.to;

/**
 * Dates without a time (value and invoice dates): the day of the window's
 * end counts, unless the window ends at midnight.
 */
export function lastDayOf(w: Window): IsoDate {
  const day = w.to.slice(0, 10);
  return w.to === midnight(day) ? addDaysIso(day, -1) : day;
}
export const dayWithin = (day: IsoDate, w: Window) =>
  day >= w.from.slice(0, 10) && day <= lastDayOf(w);

export type Change =
  | { kind: 'percent'; percent: number }
  | { kind: 'new' }
  | { kind: 'none' }
  | { kind: 'unavailable' };

/**
 * (current − previous) / previous, to one decimal. `previous` null: there
 * are no records from that time, which is not the same as zero.
 */
export function changeOf(current: number, previous: number | null): Change {
  if (previous === null) return { kind: 'unavailable' };
  if (previous !== 0)
    return {
      kind: 'percent',
      percent:
        Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10,
    };
  return current === 0 ? { kind: 'none' } : { kind: 'new' };
}
