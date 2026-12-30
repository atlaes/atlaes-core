/**
 * The date a client update promises the next one by (handover v1.2 ch. 04,
 * rows 04-21 and 04-22). The text the client gets decides: the date in it
 * becomes `claims.next_client_update_due` when it was sent, and the tasks,
 * the due lists and the client's account read that column. So the four can
 * never say different things. A date we cannot be sure of is refused, never
 * guessed. A text without a date changes nothing, and only a receipt or a
 * free message may leave it out.
 *
 * How a text is read: ./promise-text.ts, the same in the admin app.
 * Pure: no clock, no database.
 */

import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import {
  addDays,
  formatLongDate,
  updateIntervalDays,
  type IsoDate,
} from './schedule';
import { PROMISE_IN_DATE } from './applicable-templates';
import { readPromises } from './promise-text';

/** Every date the text promises the next update by, without repeats. */
export const promisedDates = (body: string): IsoDate[] => [
  ...new Set(readPromises(body).promises.map((p) => p.iso)),
];

const quoted = (sentence: string) =>
  `"${sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence}"`;

/** The variable a template takes that date from. */
export const promiseVariable = (template: ClientUpdateTemplate | null) =>
  template && PROMISE_IN_DATE.includes(template)
    ? 'date'
    : 'customerUpdateDate';

export interface PromiseInput {
  body: string;
  /** The date shown beside the editor, if the sender passed one. */
  confirmed?: IsoDate | null;
  /** The commitment that stands now. */
  current: IsoDate | null;
  today: IsoDate;
  submissionDate: IsoDate | null;
  /** Regular updates are running: the client must always have a date. */
  active: boolean;
  /** A receipt or a free message: it may leave the next update out. */
  acknowledgement?: boolean;
  /** A receipt never replaces a date the client has. */
  receipt?: boolean;
}

/** The new promise, or null when the text makes none; or why not to send. */
export function promiseOfText(i: PromiseInput): {
  date: IsoDate | null;
  problem: string | null;
} {
  const dates = promisedDates(i.body);
  const no = (problem: string) => ({ date: null, problem });
  // What lies behind us is told, not promised.
  const doubts = readPromises(i.body).unclear.filter(
    (u) => !(u.iso && u.iso <= i.today)
  );
  const example = '"You\'ll hear from us again by 8 January 2027"';
  const unreadable = doubts.find((u) => u.certain);
  if (unreadable)
    return no(
      `The date of the next update cannot be read in ${quoted(unreadable.sentence)}: write it like ${example}`
    );
  if (!dates.length && doubts.length)
    return no(
      `It is not clear whether ${quoted(doubts[0].sentence)} promises the next update. If it does, write it like ${example}. If not, add such a sentence${i.current && i.current > i.today ? ` with the date the client has, ${formatLongDate(i.current)}` : ''}`
    );
  if (dates.length > 1)
    return no(
      `The text promises the next update by two dates (${dates
        .map(formatLongDate)
        .join(' and ')}): keep one`
    );
  const [date] = dates;
  if (!date) {
    if (i.confirmed)
      return no(
        `The text does not say that the next update comes by ${formatLongDate(i.confirmed)}: write it in the text, or leave the date empty`
      );
    if (i.active && !i.acknowledgement)
      return no(
        i.current
          ? `The client was promised an update by ${formatLongDate(i.current)}: the text has to say when the next one comes`
          : 'The client has no date for the next update yet, and the text does not name one: add it'
      );
    return { date: null, problem: null };
  }
  if (i.confirmed && i.confirmed !== date)
    return no(
      `The text promises the next update by ${formatLongDate(date)}, but the date beside it is ${formatLongDate(i.confirmed)}`
    );
  if (i.receipt && i.current && i.current > i.today && date !== i.current)
    return no(
      `This receipt names ${formatLongDate(date)} for the next update, but the client has ${formatLongDate(i.current)}: write that date`
    );
  // Told again: the client has this date already.
  if (
    date === i.current &&
    (date > i.today || (i.acknowledgement && date === i.today))
  )
    return { date, problem: null };
  if (date <= i.today)
    return no(
      `The next update is promised by ${formatLongDate(date)}: choose a later day than today`
    );
  if (i.active && i.submissionDate) {
    const days = updateIntervalDays(i.submissionDate, i.today);
    const last = addDays(i.today, days);
    if (date > last)
      return no(
        `The next update is promised by ${formatLongDate(date)}, which is more than ${days} days away: choose ${formatLongDate(last)} or earlier`
      );
  }
  return { date, problem: null };
}
