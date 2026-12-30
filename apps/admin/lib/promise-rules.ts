/**
 * The date of the next client update inside the text of an e-mail, while
 * staff type. The server reads the text the same way when it is sent
 * (packages/functions/src/services/client-updates/promise.ts); a test there
 * keeps both alike. Pure; import types only.
 */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const promiseSentence = () =>
  new RegExp(
    `(\\b(?:hear from (?:me|us)|(?:first|next) update|update you|in touch)\\b[^.!?\\n]*?\\bby )(\\d{1,2} (?:${MONTH_NAMES.join('|')}) \\d{4})\\b`,
    'gi'
  );

/** "8 January 2027" from "2027-01-08". */
export function longDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

function isoOf(long: string): string | null {
  const [day, name, year] = long.split(' ');
  const month =
    MONTH_NAMES.map((m) => m.toLowerCase()).indexOf(name.toLowerCase()) + 1;
  const at = new Date(Date.UTC(Number(year), month - 1, Number(day)));
  return at.getUTCMonth() === month - 1 ? at.toISOString().slice(0, 10) : null;
}

/** The dates the text promises the next update by. */
export function promisedDates(body: string): string[] {
  const found: string[] = [];
  const sentence = promiseSentence();
  let m: RegExpExecArray | null;
  while ((m = sentence.exec(body))) {
    const iso = isoOf(m[2]);
    if (iso && found.indexOf(iso) === -1) found.push(iso);
  }
  return found;
}

/** The same text with this date in place of the promised one. */
export function putPromise(body: string, iso: string): string {
  return body.replace(
    promiseSentence(),
    (_all, before: string) => `${before}${longDate(iso)}`
  );
}

/** The line under the date: what it means for the client. */
export function promiseHint(
  body: string,
  next: { current: string | null }
): string {
  const dates = promisedDates(body);
  if (dates.length > 1)
    return 'The text names two dates for the next update. Keep one.';
  if (dates.length === 1)
    return dates[0] === next.current
      ? 'The client has this date already.'
      : 'Once this e-mail is sent, the client sees this date in their account.';
  return next.current
    ? `The text promises no date. The one the client has stays: ${longDate(next.current)}.`
    : 'The text promises no date for the next update.';
}
