/**
 * What the call screen shows and in which order. Pure; tested from
 * packages/functions/src/utils/office-calls-rules.test.ts (this app has no
 * test runner, so import types only).
 */

import type {
  CallItem,
  CallSuggestion,
  CaseDate,
  ClientUpdateChoice,
  ContactFields,
  Elapsed,
  LogCallInput,
} from './office-calls-api';

export type CallRange = 'due' | 'all';

type Row = Pick<
  CallItem,
  | 'key'
  | 'claimId'
  | 'office'
  | 'officeId'
  | 'dueDate'
  | 'time'
  | 'urgent'
  | 'overdue'
  | 'hardDeadline'
  | 'mine'
  | 'owner'
>;

/** Urgent, overdue, with a deadline, or at an agreed time today. */
export const standsOut = (i: Row, today: string) =>
  i.urgent || i.overdue || !!i.hardDeadline || (!!i.time && i.dueDate <= today);

export const inRange = (i: Row, range: CallRange, today: string) =>
  range === 'all' || i.dueDate <= today || standsOut(i, today);

const officeOf = (i: Row) => i.officeId ?? i.office?.trim().toLowerCase() ?? '';

const byDate = (a: Row, b: Row) =>
  a.dueDate.localeCompare(b.dueDate) ||
  (a.time ?? '99').localeCompare(b.time ?? '99');

export interface OfficeGroup<T> {
  key: string;
  /** Null: no office on the case yet. */
  office: string | null;
  items: T[];
}

/**
 * One group per office. What stands out comes first in its group, and its
 * office before the others.
 */
export function groupByOffice<T extends Row>(
  items: T[],
  today: string
): OfficeGroup<T>[] {
  const groups = new Map<string, OfficeGroup<T>>();
  const first = (i: T) => (standsOut(i, today) ? 0 : 1);
  for (const i of [...items].sort(
    (a, b) => first(a) - first(b) || byDate(a, b)
  )) {
    const key = officeOf(i);
    const group = groups.get(key);
    if (group) group.items.push(i);
    else groups.set(key, { key, office: i.office, items: [i] });
  }
  return Array.from(groups.values());
}

/** "Save and next": the next case at this office that is mine or nobody's. */
export function nextAtOffice<T extends Row>(
  items: T[],
  done: Pick<Row, 'claimId' | 'office' | 'officeId'>,
  today: string
): T | null {
  const office = officeOf(done as Row);
  const [group] = groupByOffice(
    items.filter(
      (i) =>
        officeOf(i) === office &&
        i.claimId !== done.claimId &&
        (i.mine || !i.owner)
    ),
    today
  );
  return group?.items[0] ?? null;
}

// ------------------------------------------------------------------- form

export interface CallForm {
  itemKey: string;
  contactDate: string;
  channel: LogCallInput['channel'];
  reached: 'yes' | 'no' | '';
  personReached: string;
  outcome: string;
  clientNote: string;
  uncertain: boolean;
  newOffice: string;
  correctsContactId: string;
  contact: { name: string; directLine: string; extension: string };
  /** Null until the person changes it: the suggestion applies. */
  nextDate: string | null;
  nextTime: string;
  nextAgreed: boolean;
  nextReason: string;
  /** After a complaint: the office named no next step. */
  noNextStep: boolean;
  /** Null until the person changes it: the suggestion applies. */
  clientUpdate: ClientUpdateChoice | null;
  askForLetter: boolean;
  clientTask: boolean;
  clientReason: string;
  clientDue: string;
  clientUrgent: boolean;
}

export const emptyForm = (today: string, itemKey: string): CallForm => ({
  itemKey,
  contactDate: today,
  channel: 'phone',
  reached: '',
  personReached: '',
  outcome: '',
  clientNote: '',
  uncertain: false,
  newOffice: '',
  correctsContactId: '',
  contact: { name: '', directLine: '', extension: '' },
  nextDate: null,
  nextTime: '',
  nextAgreed: false,
  nextReason: '',
  noNextStep: false,
  clientUpdate: null,
  askForLetter: true,
  clientTask: false,
  clientReason: '',
  clientDue: '',
  clientUrgent: false,
});

/** The date in the field: what the person chose, else the suggestion. */
export const nextDateOf = (
  f: Pick<CallForm, 'nextDate'>,
  s: Pick<CallSuggestion, 'dueDate'> | undefined
) => f.nextDate ?? s?.dueDate ?? '';

/** Suggested from the outcome; the person can choose another one. */
export function suggestClientUpdate(
  f: Pick<
    CallForm,
    'reached' | 'uncertain' | 'newOffice' | 'correctsContactId'
  >,
  history: { reached: boolean }[]
): { choice: ClientUpdateChoice; reason: string } {
  if (f.reached !== 'yes')
    return { choice: 'none', reason: 'nobody was reached' };
  if (f.correctsContactId)
    return { choice: 'now', reason: 'an earlier answer was corrected' };
  if (f.newOffice.trim())
    return { choice: 'now', reason: 'another office has the case' };
  if (f.uncertain)
    return {
      choice: 'now',
      reason: 'a new estimate: the case manager decides what is safe to say',
    };
  if (!history.some((h) => h.reached))
    return { choice: 'now', reason: 'the first answer from the office' };
  return { choice: 'next', reason: 'no change since the last answer' };
}

/** Null: the client gets no updates on this case, nothing to choose. */
export const clientUpdateOf = (
  f: CallForm,
  data: { clientUpdates: boolean; history: { reached: boolean }[] }
): ClientUpdateChoice | null =>
  !data.clientUpdates
    ? null
    : f.reached !== 'yes'
      ? 'none'
      : (f.clientUpdate ?? suggestClientUpdate(f, data.history).choice);

/** Why the form cannot be saved yet; null: it can. */
export function missing(
  f: CallForm,
  nextDate: string,
  /** It is the call after a complaint. */
  complaint = false
): string | null {
  if (!f.reached) return 'Say whether you reached somebody.';
  if (!f.outcome.trim()) return 'Write down what happened.';
  if (!nextDate && f.reached === 'no' && f.itemKey)
    return 'Set the date of the next attempt.';
  if (!nextDate && f.itemKey.startsWith('decision:'))
    return 'Set the next follow-up: the decision letter is still missing.';
  if (complaint && f.reached === 'yes' && !nextDate && !f.noNextStep)
    return 'Set the next follow-up, or say that the office named no next step.';
  if (!nextDate && !f.noNextStep && (f.nextTime || f.nextAgreed))
    return 'Set the date of the next follow-up.';
  if (f.clientTask && (!f.clientReason.trim() || !f.clientDue))
    return 'Client service needs a reason and a date.';
  return null;
}

const text = (v: string) => v.trim() || null;

export function toInput(
  f: CallForm,
  nextDate: string,
  requestId: string,
  clientUpdate: ClientUpdateChoice | null = null
): LogCallInput {
  // The fields for an answer are hidden otherwise, and may still hold text.
  const reached = f.reached === 'yes';
  const noNextStep = reached && f.noNextStep;
  const contact: ContactFields = {
    name: text(f.contact.name),
    directLine: text(f.contact.directLine),
    extension: text(f.contact.extension),
  };
  return {
    requestId,
    itemKey: f.itemKey || null,
    contactDate: f.contactDate,
    channel: f.channel,
    reached,
    personReached: reached ? text(f.personReached) : null,
    outcome: f.outcome.trim(),
    clientNote: reached ? text(f.clientNote) : null,
    uncertain: reached && f.uncertain,
    newOffice: reached ? text(f.newOffice) : null,
    correctsContactId: (reached && f.correctsContactId) || null,
    caseContact:
      reached && Object.values(contact).some(Boolean) ? contact : null,
    next:
      nextDate && !noNextStep
        ? {
            dueDate: nextDate,
            time: f.nextTime || null,
            agreed: f.nextAgreed,
            reason: text(f.nextReason),
          }
        : null,
    noNextStep,
    clientUpdate,
    askForLetter: f.askForLetter,
    clientTask: f.clientTask
      ? {
          reason: f.clientReason.trim(),
          dueDate: f.clientDue,
          priority: f.clientUrgent ? 'urgent' : 'normal',
        }
      : null,
  };
}

/** Before a further call is requested: the one that is open already. */
export function openCallNote(
  dates: Pick<CaseDate, 'kind' | 'label' | 'dueDate' | 'owner'>[] | undefined,
  date: (value: string) => string
): string | null {
  const [first, ...more] = (dates ?? []).filter(
    (d) => d.kind === 'office_call'
  );
  if (!first) return null;
  return `A call is open on this case already: ${first.label}, ${date(first.dueDate)}, ${
    first.owner ?? 'nobody assigned'
  }${more.length ? ` (and ${more.length} more)` : ''}. Create another one only if it is about something else.`;
}

// ------------------------------------------------------------------- text

export function elapsedText(e: Elapsed): string {
  const months = e.months === 1 ? '1 full month' : `${e.months} full months`;
  return `${e.percent} % of the six months has passed (${months} since posting)`;
}
