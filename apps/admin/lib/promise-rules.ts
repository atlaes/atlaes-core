/**
 * The date of the next client update inside the text of an e-mail, while
 * staff type. The server reads the text the same way when it is sent
 * (packages/functions/src/services/client-updates/promise.ts). Pure.
 */
import { readPromises } from './promise-text';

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

/** "8 January 2027" from "2027-01-08". */
export function longDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

/** The dates the text promises the next update by. */
export function promisedDates(body: string): string[] {
  return readPromises(body)
    .promises.map((p) => p.iso)
    .filter((iso, n, all) => all.indexOf(iso) === n);
}

/** The same text with this date in place of the promised one. */
export function putPromise(body: string, iso: string): string {
  return readPromises(body).promises.reduceRight(
    (text, p) =>
      text.slice(0, p.at) + longDate(iso) + text.slice(p.at + p.length),
    body
  );
}

/** Under a free message: only when it says something about the date. */
export function messagePromiseHint(
  body: string,
  current: string | null
): string | null {
  const { promises, unclear } = readPromises(body);
  return promises.length || unclear.length
    ? promiseHint(body, { current })
    : null;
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
  if (readPromises(body).unclear.length)
    return 'No clear date for the next update. Write it like "You\'ll hear from us again by 8 January 2027".';
  return next.current
    ? `The text promises no date. The one the client has stays: ${longDate(next.current)}.`
    : 'The text promises no date for the next update.';
}
