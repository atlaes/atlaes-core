/**
 * The dates in an e-mail to a client, while staff type: which one is our
 * next update, and which are not. The server checks the same when it is sent
 * (packages/functions/src/services/client-updates/promise.ts). The wording
 * only fills in the field and gives hints. Pure.
 */
import type { PromiseAnswer } from './client-emails-api';
import { datesAhead, datesIn, readPromises } from './promise-text';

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

export interface PromiseForm {
  /** Chosen in the field; undefined: what the wording suggests. */
  chosen?: string | null;
  /** Ticked: "This date is not our next update". */
  ticked: string[];
}

export const emptyPromise: PromiseForm = { ticked: [] };

export interface PromiseView {
  /** The field "Next update promised by". */
  date: string;
  /** One tick for each. */
  others: {
    iso: string;
    label: string;
    ticked: boolean;
    /** The sentence reads like our promise. */
    likePromise: boolean;
  }[];
  hint: string;
  answer: PromiseAnswer;
}

/** What the form shows for this text, and what goes to the server. */
export function promiseView(
  form: PromiseForm,
  text: { subject: string; body: string },
  next: { current: string | null; ended: boolean },
  today: string
): PromiseView {
  const suggested = promisedDates(text.body).filter((d) => d > today);
  const date = next.ended
    ? ''
    : form.chosen !== undefined
      ? form.chosen || ''
      : suggested.length === 1
        ? suggested[0]
        : '';
  const others = datesAhead(`${text.subject}\n\n${text.body}`, today, date).map(
    ({ iso, written }) => ({
      iso,
      label:
        written.indexOf(longDate(iso)) >= 0
          ? longDate(iso)
          : `${longDate(iso)} ("${written}")`,
      ticked: form.ticked.indexOf(iso) >= 0,
      likePromise: suggested.indexOf(iso) >= 0,
    })
  );
  return {
    date,
    others,
    hint: promiseHint(text.body, date, next, today),
    answer: {
      promisedUpdateDate: date || null,
      otherDates: others.filter((o) => o.ticked).map((o) => o.iso),
    },
  };
}

/** A new date in the field; a sentence that promises one follows it. */
export function choosePromise(
  form: PromiseForm,
  body: string,
  iso: string
): { form: PromiseForm; body: string } {
  if (iso && promisedDates(body).length === 1)
    return {
      form: { ...form, chosen: undefined },
      body: putPromise(body, iso),
    };
  return { form: { ...form, chosen: iso || null }, body };
}

export const tickDate = (
  form: PromiseForm,
  iso: string,
  on: boolean
): PromiseForm => ({
  ...form,
  ticked: form.ticked.filter((d) => d !== iso).concat(on ? [iso] : []),
});

/** The line under the date: what it means for the client. */
function promiseHint(
  body: string,
  date: string,
  next: { current: string | null; ended: boolean },
  today: string
): string {
  if (next.ended)
    return 'This case has no next update: it is closed or its updates have stopped. Do not promise one.';
  if (date) {
    if (!datesIn(body, today).some((d) => d.isos.indexOf(date) >= 0))
      return `Write this date in the text too, like "You'll hear from us again by ${longDate(date)}".`;
    return date === next.current
      ? 'The client has this date already.'
      : 'Once this e-mail is sent, the client sees this date in their account.';
  }
  const { promises, unclear } = readPromises(body);
  if (promises.length || unclear.length)
    return 'The text may promise our next update. If so, write it like "You\'ll hear from us again by 8 January 2027" and choose that date here.';
  return next.current
    ? `No new date. The one the client has stays: ${longDate(next.current)}.`
    : 'No date for the next update.';
}
