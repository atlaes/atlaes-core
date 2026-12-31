/**
 * The two dates in the text about a complaint (M6A): when we follow up with
 * the office, which is the open complaint call, and when the client hears
 * from us, which is the promise they have. They change separately, and an
 * unsent draft follows both; a text that was sent stays. Pure.
 */

import { formatLongDate, latestNextUpdate, type IsoDate } from './schedule';
import type { TemplateVariables } from './templates';

/** The promise the draft was written with ('' for none). */
const PROMISE = '__complaintPromise';
/** A follow-up date that no longer holds; a changed text may still name it. */
const OLD_CALL = '__complaintOldCall';

export interface ComplaintDates {
  /** The open complaint call. */
  callDue: IsoDate | null;
  /** `claims.next_client_update_due`. */
  promised: IsoDate | null;
  submissionDate: IsoDate;
  today: IsoDate;
}

/** The promise while it is ahead and early enough, else the latest date. */
function clientDate(d: ComplaintDates): IsoDate {
  const latest = latestNextUpdate(d.submissionDate, d.today);
  return d.promised && d.promised > d.today && d.promised < latest
    ? d.promised
    : latest;
}

/** No call open: the date stays a placeholder, and staff write the step. */
export const complaintVariables = (d: ComplaintDates): TemplateVariables => ({
  actionDate: d.callDue ? formatLongDate(d.callDue) : null,
  customerUpdateDate: formatLongDate(clientDate(d)),
  [PROMISE]: d.promised ?? '',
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

/** The draft with the dates that hold now; null: they are in it already. */
export function refreshComplaint(
  draft: Draft,
  edited: boolean,
  d: ComplaintDates
): RefreshedDraft | null {
  const old = draft.variables ?? {};
  // From the six-month review or from before the complaints were recorded.
  if (!(PROMISE in old)) return null;
  const now = complaintVariables(d);
  const callMoved = (old.actionDate ?? null) !== (now.actionDate ?? null);
  // A date staff chose in the draft stays, unless the promise itself moved.
  const promiseMoved =
    old[PROMISE] !== now[PROMISE] &&
    old.customerUpdateDate !== now.customerUpdateDate;
  if (!callMoved && !promiseMoved) return null;
  const variables: Record<string, string | null> = {
    ...old,
    [PROMISE]: now[PROMISE] ?? '',
  };
  if (callMoved) variables.actionDate = now.actionDate ?? null;
  if (promiseMoved)
    variables.customerUpdateDate = now.customerUpdateDate ?? null;
  if (!edited) return { variables, body: null };
  // Only in the sentence of the template: the same day may stand elsewhere.
  let body = draft.draftBody ?? '';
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
