/**
 * The facts in the text about a complaint (M6A): how long the client has
 * waited, when we follow up with the office (the open complaint call), and
 * when the client hears from us (the promise they have). They are counted
 * for the day the text goes out, whatever draft it started from. An unsent
 * draft follows them; a text that was sent stays. Pure.
 */

import { waitInWords } from '../../utils/complaints';
import { elapsedOf } from '../office-calls/dates';
import {
  addDays,
  formatLongDate,
  FORTNIGHTLY_INTERVAL_DAYS,
  latestNextUpdate,
  toIsoDate,
  type IsoDate,
} from './schedule';
import type { TemplateVariables } from './templates';

/** The promise the draft was written with ('' for none). */
const PROMISE = '__complaintPromise';
/** A follow-up date that no longer holds; a changed text may still name it. */
const OLD_CALL = '__complaintOldCall';
/** What the template says when no length is on the draft. */
const DEFAULT_WAIT = 'six months';

export interface ComplaintDates {
  /** The open complaint call, also when its day has passed. */
  callDue: IsoDate | null;
  /** `claims.next_client_update_due`. */
  promised: IsoDate | null;
  submissionDate: IsoDate;
  today: IsoDate;
}

/** How long the client has waited, in full months ("eight months"). */
export const waitLengthOf = (posted: IsoDate, today: IsoDate): string =>
  waitInWords(elapsedOf(posted, today)?.months ?? 0);

/** The last day this text may promise. */
const lastDay = (today: IsoDate) => addDays(today, FORTNIGHTLY_INTERVAL_DAYS);

/** Ahead, and within the two weeks the text promises. */
const fits = (date: IsoDate | null, today: IsoDate): boolean =>
  !!date && date > today && date <= lastDay(today);

/** The promise while it fits, else the latest date. */
const clientDate = (d: ComplaintDates): IsoDate =>
  fits(d.promised, d.today)
    ? d.promised!
    : latestNextUpdate(d.submissionDate, d.today, FORTNIGHTLY_INTERVAL_DAYS);

/** "3 December 2026" as a day; null: something else. */
function dayOf(written: string | null | undefined): IsoDate | null {
  const day = written ? new Date(`${written} UTC`) : null;
  return day && !Number.isNaN(day.getTime()) ? toIsoDate(day) : null;
}

/**
 * No call open, or its day has passed: the date stays a placeholder, which
 * blocks sending until the call is logged or planned again.
 */
export const complaintVariables = (d: ComplaintDates): TemplateVariables => ({
  waitLength: waitLengthOf(d.submissionDate, d.today),
  actionDate:
    d.callDue && d.callDue >= d.today ? formatLongDate(d.callDue) : null,
  customerUpdateDate: formatLongDate(clientDate(d)),
  [PROMISE]: d.promised ?? '',
  [OLD_CALL]: null,
});

interface Draft {
  variables: Record<string, string | null> | null;
  draftBody: string | null;
}

export interface RefreshedDraft {
  variables: Record<string, string | null>;
  /** Null: render the template again, nobody changed the text. */
  body: string | null;
}

/** The draft with what holds now; null: it is in it already. */
export function refreshComplaint(
  draft: Draft,
  edited: boolean,
  d: ComplaintDates
): RefreshedDraft | null {
  const old = draft.variables ?? {};
  const now = complaintVariables(d);
  const oldWait = old.waitLength || DEFAULT_WAIT;
  const waitMoved = oldWait !== now.waitLength;
  const callMoved = (old.actionDate ?? null) !== (now.actionDate ?? null);
  // A date staff chose in the draft stays while it can be promised, unless
  // the promise itself moved.
  const promiseMoved =
    old.customerUpdateDate !== now.customerUpdateDate &&
    ((PROMISE in old && old[PROMISE] !== now[PROMISE]) ||
      !fits(dayOf(old.customerUpdateDate), d.today));
  if (!waitMoved && !callMoved && !promiseMoved) return null;
  const variables: Record<string, string | null> = {
    ...old,
    waitLength: now.waitLength ?? null,
    [PROMISE]: now[PROMISE] ?? '',
  };
  if (callMoved) variables.actionDate = now.actionDate ?? null;
  if (promiseMoved)
    variables.customerUpdateDate = now.customerUpdateDate ?? null;
  if (!edited) return { variables, body: null };
  // Only in the sentence of the template: the same words may stand elsewhere.
  let body = draft.draftBody ?? '';
  if (waitMoved)
    body = body.replaceAll(`waiting ${oldWait}`, `waiting ${now.waitLength}`);
  if (callMoved && old.actionDate) {
    if (now.actionDate)
      body = body.replaceAll(
        `follow up by ${old.actionDate}`,
        `follow up by ${now.actionDate}`
      );
    variables[OLD_CALL] = old.actionDate;
  }
  if (promiseMoved && old.customerUpdateDate)
    body = body.replaceAll(
      `next update by ${old.customerUpdateDate}`,
      `next update by ${now.customerUpdateDate}`
    );
  return { variables, body };
}

/** Why a changed text cannot go out: it names the follow-up from before. */
export function oldCallProblem(draft: Draft): string | null {
  const v = draft.variables ?? {};
  const old = v[OLD_CALL];
  if (
    !old ||
    [v.actionDate, v.customerUpdateDate, v.date].includes(old) ||
    !(draft.draftBody ?? '').includes(old)
  )
    return null;
  return v.actionDate
    ? `The text names ${old}, but the call to the pension office is planned for ${v.actionDate} now: correct the date`
    : `The text names ${old}, but no call about the complaint is planned any more: write what happens next`;
}

const COUNTED =
  /\bwaiting (?:for )?((?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+) months?)\b/gi;

/**
 * The opening sentence of M6B counts other months than have passed; null: it
 * is right, or staff wrote another one.
 */
export function waitProblem(body: string, wait: string): string | null {
  const said = /\bYou['’]ve been waiting (\w+ months?)\b/i.exec(body)?.[1];
  if (!said) return null;
  const n = Number.parseInt(said, 10);
  return (n ? waitInWords(n) : said.toLowerCase()) === wait
    ? null
    : `The text says the client has been waiting ${said}, but it is ${wait}: correct it`;
}

/** Why the draft, brought up to date, still cannot go out; null: it can. */
export function complaintProblem(
  draft: Draft & { unresolvedPlaceholders?: string[] | null },
  d: ComplaintDates,
  /** The field "Next update promised by". */
  promising: IsoDate | null = null
): string | null {
  if (
    d.callDue &&
    d.callDue < d.today &&
    draft.unresolvedPlaceholders?.includes('actionDate')
  )
    return `The call about the complaint was due on ${formatLongDate(d.callDue)}: log it or give it a new date, then this text can name the next step`;
  const old = oldCallProblem(draft);
  if (old) return old;
  const wait = complaintVariables(d).waitLength!;
  for (const [, said] of (draft.draftBody ?? '').matchAll(COUNTED)) {
    const n = Number.parseInt(said, 10);
    if ((n ? waitInWords(n) : said.toLowerCase()) !== wait)
      return `The text says the client has been waiting ${said}, but it is ${wait}: correct it`;
  }
  if (promising && promising > lastDay(d.today))
    return `This text promises an update at least every two weeks: choose ${formatLongDate(lastDay(d.today))} or earlier for the next one`;
  return null;
}
