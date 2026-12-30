/**
 * The date a client update promises the next one by (handover v1.2 ch. 04,
 * rows 04-21 and 04-22). The sender names it in the field "Next update
 * promised by"; the text has to contain it, and every other day ahead in the
 * text has to be ticked as "not our next update". No wording decides. Once
 * sent, the date becomes `claims.next_client_update_due`, which the tasks,
 * the due lists and the client's account read. So the four can never say
 * different things without somebody having confirmed it.
 *
 * How dates are found: ./promise-text.ts, the same in the admin app.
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
import { datesAhead, datesIn, readPromises } from './promise-text';

/** What the words suggest: to fill in the field and a draft, no more. */
export const promisedDates = (body: string): IsoDate[] => [
  ...new Set(readPromises(body).promises.map((p) => p.iso)),
];

/** The variable a template takes that date from. */
export const promiseVariable = (template: ClientUpdateTemplate | null) =>
  template && PROMISE_IN_DATE.includes(template)
    ? 'date'
    : 'customerUpdateDate';

/** What the sender says about the dates in the text. */
export interface PromiseAnswer {
  /** The field "Next update promised by". */
  promisedUpdateDate?: IsoDate | null;
  /** Ticked: "This date is not our next update". */
  otherDates?: IsoDate[];
}

export interface PromiseInput extends PromiseAnswer {
  subject?: string;
  body: string;
  /** The commitment that stands now. */
  current: IsoDate | null;
  today: IsoDate;
  submissionDate: IsoDate | null;
  /** Regular updates are running: the client must always have a date. */
  active: boolean;
  /** Closed or stopped: there is no next update to promise. */
  ended?: boolean;
  /** A receipt or a free message: it may leave the next update out. */
  acknowledgement?: boolean;
  /** A receipt never replaces a date the client has. */
  receipt?: boolean;
}

/** The new promise, or null when there is none; or why not to send. */
export function promiseOfText(i: PromiseInput): {
  date: IsoDate | null;
  problem: string | null;
} {
  const text = `${i.subject ?? ''}\n\n${i.body}`;
  const date = i.promisedUpdateDate ?? null;
  const no = (problem: string) => ({ date: null, problem });

  if (date && i.ended)
    return no(
      `This case has no next update, because it is closed or its updates have stopped: leave "Next update promised by" empty and take the promise of ${formatLongDate(date)} out of the text`
    );
  const dates = datesIn(text, i.today);
  const impossible = dates.find((d) => !d.isos.length);
  if (impossible)
    return no(`"${impossible.written}" is not a day: correct it in the text`);
  if (date && !datesIn(i.body, i.today).some((d) => d.isos.includes(date)))
    return no(
      `The text does not name ${formatLongDate(date)}, the date in "Next update promised by": write it in the text, or change the field`
    );
  const open = datesAhead(text, i.today, date).filter(
    (d) => !i.otherDates?.includes(d.iso)
  );
  if (open.length) {
    const names = open
      .map((d) => {
        const long = formatLongDate(d.iso);
        return d.written.includes(long) ? long : `${long} ("${d.written}")`;
      })
      .join(' and ');
    const tick = 'tick "This date is not our next update"';
    return no(
      i.ended
        ? `The text names ${names}, but this case has no next update: take out what promises one, or ${tick}`
        : `The text names ${names}: put the date of our next update in "Next update promised by", or ${tick}`
    );
  }
  if (!date) {
    if (i.active && !i.acknowledgement)
      return no(
        i.current
          ? `The client was promised an update by ${formatLongDate(i.current)}: the text has to say when the next one comes, and "Next update promised by" has to name that date`
          : 'The client has no date for the next update yet: write one in the text and in "Next update promised by"'
      );
    return { date: null, problem: null };
  }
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
