/**
 * Daily ECB euro reference rates. They only illustrate a managed conversion
 * (addendum of 21 Dec 2026 to spec v1.5): the agreed cost is what the client
 * signs, and nothing may wait for this feed or depend on it.
 *
 * The rates are kept in memory. The server refreshes them in the background
 * once a newer publication can be out; a request waits, briefly, only while
 * there is nothing usable at all.
 */

import { logger } from '../../utils/logger';
import type { ReferenceRate } from './providers';

const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const TIMEOUT_MS = 3000;
/** A failed or unchanged fetch is not repeated before this. */
const RETRY_MS = 60_000;
const REFRESH_MS = 15 * 60_000;

/** Published around 16:00 Frankfurt time; missing only after this hour. */
const PUBLISHED_FROM_HOUR = 16;
const PUBLISHED_BY_HOUR = 18;

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Easter Sunday (Gregorian), as a UTC date. */
function easter(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h =
    (19 * a +
      b -
      Math.floor(b / 4) -
      Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) +
      15) %
    30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1));
}

/** No reference rates at weekends and on the TARGET closing days. */
export function ecbPublishesOn(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`);
  if (d.getUTCDay() === 0 || d.getUTCDay() === 6) return false;
  if (['01-01', '05-01', '12-25', '12-26'].includes(day.slice(5))) return false;
  const e = easter(d.getUTCFullYear()).getTime();
  return (
    day !== iso(new Date(e - 2 * DAY_MS)) && day !== iso(new Date(e + DAY_MS))
  );
}

function frankfurt(now: Date): { day: string; hour: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value])
  );
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** Date of the latest publication, given the hour it is out by. */
function latestPublication(now: Date, byHour: number): string {
  const { day, hour } = frankfurt(now);
  let t = Date.parse(`${day}T00:00:00Z`);
  if (hour < byHour) t -= DAY_MS;
  while (!ecbPublishesOn(iso(new Date(t)))) t -= DAY_MS;
  return iso(new Date(t));
}

/**
 * The rate is the latest one there should be: Friday's until Monday
 * afternoon, and over ECB closing days. Older or future dates are not used.
 */
export function rateIsCurrent(date: string, now: Date = new Date()): boolean {
  return (
    date >= latestPublication(now, PUBLISHED_BY_HOUR) &&
    date <= frankfurt(now).day
  );
}

let cache: {
  date: string;
  rates: Record<string, number>;
  retrievedAt: string;
} | null = null;
let lastTry = 0;
let pending: Promise<void> | null = null;

/** Tests only. */
export function clearEcbCache(): void {
  cache = null;
  lastTry = 0;
  pending = null;
}

/** Parses the ECB daily XML into { date, rates }. Pure. */
export function parseEcbDailyXml(
  xml: string
): { date: string; rates: Record<string, number> } | null {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!date) return null;
  const rates: Record<string, number> = {};
  const re = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const n = Number(m[2]);
    if (Number.isFinite(n) && n > 0) rates[m[1]] = n;
  }
  return Object.keys(rates).length ? { date, rates } : null;
}

/** Fetches once a newer publication can be out. Never throws. */
export async function refreshEcbRates(now: Date = new Date()): Promise<void> {
  if (cache && cache.date >= latestPublication(now, PUBLISHED_FROM_HOUR))
    return;
  if (pending) return pending;
  if (Date.now() - lastTry < RETRY_MS) return;
  lastTry = Date.now();
  pending = (async () => {
    try {
      const res = await fetch(ECB_URL, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`ECB feed HTTP ${res.status}`);
      const parsed = parseEcbDailyXml(await res.text());
      if (!parsed) throw new Error('ECB feed unparseable');
      cache = { ...parsed, retrievedAt: new Date().toISOString() };
    } catch (error) {
      logger.warn('ECB reference rates not refreshed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** Server start: keeps the rates fresh without any client waiting. */
export function startEcbRefresh(): void {
  void refreshEcbRates();
  setInterval(() => void refreshEcbRates(), REFRESH_MS).unref();
}

/** null: outside the ECB's coverage, or no current rate to show. */
export async function ecbReferenceRate(
  currency: string
): Promise<ReferenceRate | null> {
  const refresh = refreshEcbRates();
  if (!cache || !rateIsCurrent(cache.date)) await refresh;
  if (!cache || !rateIsCurrent(cache.date)) return null;
  const rate = cache.rates[currency.toUpperCase()];
  return rate
    ? { rate, date: cache.date, retrievedAt: cache.retrievedAt }
    : null;
}
