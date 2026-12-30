/**
 * The date a client update promises the next one by (handover v1.2 ch. 04,
 * rows 04-21 and 04-22). The text the client gets decides: the date in it
 * becomes `claims.next_client_update_due` when it was sent, and the tasks,
 * the due lists and the client's account read that column. So the four can
 * never say different things. A text without a date changes nothing.
 *
 * The same reading of a text runs in the admin app while staff type
 * (apps/admin/lib/promise-rules.ts); promise.test.ts keeps both alike.
 * Pure: no clock, no database.
 */

import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import {
  addDays,
  formatLongDate,
  toIsoDate,
  updateIntervalDays,
  type IsoDate,
} from './schedule';
import { PROMISE_IN_DATE } from './applicable-templates';

const MONTHS =
  'January|February|March|April|May|June|July|August|September|October|November|December';
/** "you'll hear from me by 8 January 2027", in the words of the texts. */
const promiseSentence = () =>
  new RegExp(
    `\\b(?:hear from (?:me|us)|(?:first|next) update|update you|in touch)\\b[^.!?\\n]*?\\bby (\\d{1,2} (?:${MONTHS}) \\d{4})\\b`,
    'gi'
  );

const isoOf = (long: string): IsoDate | null => {
  const at = new Date(`${long} UTC`);
  if (Number.isNaN(at.getTime())) return null;
  const iso = toIsoDate(at);
  // "31 February" is read as a day in March.
  return formatLongDate(iso).toLowerCase() === long.toLowerCase() ? iso : null;
};

/** Every date the text promises the next update by, without repeats. */
export function promisedDates(body: string): IsoDate[] {
  const found = new Set<IsoDate>();
  for (const m of body.matchAll(promiseSentence())) {
    const iso = isoOf(m[1].replace(/^0/, ''));
    if (iso) found.add(iso);
  }
  return [...found];
}

const SHORT = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*';
const OTHER_DATE = `(?:\\d{1,2}(?:st|nd|rd|th)?\\.?\\s*(?:of\\s+)?${SHORT}\\b|${SHORT}\\.?\\s+\\d{1,2}\\b|\\d{1,2}[./]\\d{1,2}\\b|\\d{4}-\\d{2}-\\d{2}\\b)`;
const OTHER_PROMISE = new RegExp(
  `\\b(?:hear from (?:me|us)|(?:first|next) update|update you|in touch)\\b[^.!?\\n]*?\\b(?:by|on|before|until)\\s+(?:the\\s+)?(?:[a-z]+,?\\s+)?${OTHER_DATE}`,
  'i'
);

/** A promise whose date is written another way ("by 8 Jan", "on 8.1."). */
export const unreadablePromise = (body: string): boolean =>
  OTHER_PROMISE.test(body.replace(promiseSentence(), ''));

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
  /** A receipt: it may say nothing about the next update. */
  acknowledgement?: boolean;
}

/** The new promise, or null when the text makes none; or why not to send. */
export function promiseOfText(i: PromiseInput): {
  date: IsoDate | null;
  problem: string | null;
} {
  const dates = promisedDates(i.body);
  const no = (problem: string) => ({ date: null, problem });
  if (unreadablePromise(i.body))
    return no(
      'The date of the next update cannot be read: write it like "by 8 January 2027"'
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
    if (i.active && !i.acknowledgement && (!i.current || i.current <= i.today))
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
