/**
 * Public holidays in Berlin, for the working calendar in Settings: the
 * nationwide ones and 8 March. Those of other states are added there by hand.
 * Tested in packages/functions/src/utils/settings-groups.test.ts.
 */

export interface ClosedDay {
  date: string;
  label: string;
}

/** Gregorian Easter Sunday (Meeus/Jones/Butcher), as a UTC time. */
function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

export function publicHolidays(year: number): ClosedDay[] {
  const easter = easterSunday(year);
  const after = (days: number) =>
    new Date(easter + days * 86_400_000).toISOString().slice(0, 10);
  return [
    { date: `${year}-01-01`, label: 'New Year' },
    { date: `${year}-03-08`, label: 'International Women’s Day (Berlin)' },
    { date: after(-2), label: 'Good Friday' },
    { date: after(1), label: 'Easter Monday' },
    { date: `${year}-05-01`, label: 'Labour Day' },
    { date: after(39), label: 'Ascension Day' },
    { date: after(50), label: 'Whit Monday' },
    { date: `${year}-10-03`, label: 'German Unity Day' },
    { date: `${year}-12-25`, label: 'Christmas Day' },
    { date: `${year}-12-26`, label: 'Second day of Christmas' },
  ].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The next year whose holidays are not in the calendar, with the days to
 * add; null when this year and the two after it are. A year counts as
 * entered once one of its nationwide holidays after New Year is listed, so a
 * holiday that was removed on purpose does not come back. 8 March alone says
 * nothing: it may have been added by hand.
 */
export function holidaysToAdd(
  closures: ClosedDay[],
  thisYear: number
): { year: number; days: ClosedDay[] } | null {
  const listed = new Set(closures.map((c) => c.date));
  for (const year of [thisYear, thisYear + 1, thisYear + 2]) {
    const [newYear, ...rest] = publicHolidays(year);
    if (rest.some((d) => listed.has(d.date) && !d.date.endsWith('-03-08')))
      continue;
    return {
      year,
      days: [newYear, ...rest].filter((d) => !listed.has(d.date)),
    };
  }
  return null;
}
