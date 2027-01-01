/**
 * Checks on a client update right before it is sent, besides those in
 * `templates.ts` (handover v1.2 ch. 04: "Block unresolved placeholders,
 * incorrect recipients, stale dates, invalid links, conflicting drafts and
 * unsupported claims"). Pure: no clock, no database.
 */

import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import { toIsoDate, type IsoDate } from './schedule';
import { WAITING } from './applicable-templates';
import { isRoutineAcknowledgement } from './templates';
import { hasPlaceholderText, progressProblem } from './text-gaps';

/** In a draft's variables: staff looked at what arrived after it. */
export const EVIDENCE_CHECKED = '__evidenceCheckedAt';

export interface DispatchCheckInput {
  template: ClientUpdateTemplate;
  subject: string;
  body: string;
  today: IsoDate;
  /** Current address of the client's account. */
  to: string;
  /** The address staff saw next to the draft. */
  expectedTo?: string | null;
  clientName: { first: string | null; last: string | null };
  accountUrl: string;
  customerTaskOpen: boolean;
  decisionOnFile: boolean;
  /** A decision nobody has verified yet: internal, not for the client. */
  decisionWaiting: boolean;
  /** What came is a recorded rejection, no refund decision. */
  officeRejected?: boolean;
  /** Why the template does not fit the case (draftProblem). */
  templateProblem: string | null;
  templateTitle: string;
  /** Other update drafts of the case, open or on their way out. */
  otherDrafts: { templateKey: string | null }[];
  /** Reviewer on file, for the texts that name them. */
  reviewer: { name: string | null; role: string | null };
  /** A letter or a reply came since the last update. */
  heardSinceLast?: boolean;
  /** A payment is booked: the text cannot say we wait for it. */
  fundsOnFile?: boolean;
  /** Contacts recorded after the draft was written or last checked. */
  newerContacts: { contactDate: IsoDate }[];
  promisedUpdateDate?: IsoDate | null;
  /** The text names another follow-up than the planned one. */
  followUpProblem?: string | null;
  /** From six months: the text names no next step with its date. */
  nextStepProblem?: string | null;
  /** The text counts other months than the client has waited. */
  waitProblem?: string | null;
}

const NAMES_REVIEWER: ClientUpdateTemplate[] = ['M5', 'M6B'];

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .toLowerCase();

const LONG_DATE =
  /\b(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})\b/g;

/** What the client is told will happen; other past dates are history. */
const FORWARD =
  /\b(I'll|we'll|you'll|will (arrive|review|contact|follow up)|is (due|scheduled)|please (upload|post|send))/i;

/** Past dates the text still announces ("I'll update you by …"). */
export function staleDates(body: string, today: IsoDate): string[] {
  const found = new Set<string>();
  // Sentences; the account link and list lines count as their own.
  for (const sentence of body.replace(/’/g, "'").split(/(?<=[.!?])\s+|\n/)) {
    if (!FORWARD.test(sentence)) continue;
    for (const m of sentence.matchAll(LONG_DATE)) {
      // "Our enquiry, sent on 3 May": only dates something is due by.
      const before = sentence.slice(0, m.index);
      if (!/\b(by|for|until|before)\s+$/i.test(before)) continue;
      if (toIsoDate(new Date(`${m[0]} UTC`)) < today) found.add(m[0]);
    }
  }
  return [...found];
}

/** Links that are not a complete https address. */
export function invalidLinks(body: string, accountUrl: string): string[] {
  const bad = new Set<string>();
  for (const m of body.matchAll(/\b(?:https?:\/*|www\.)[^\s<>"]*/gi)) {
    const link = m[0].replace(/[.,;:!?)]+$/, '');
    if (link === accountUrl) continue;
    let ok = false;
    try {
      const url = new URL(link);
      ok = url.protocol === 'https:' && url.hostname.includes('.');
    } catch {
      ok = false;
    }
    if (!ok) bad.add(link);
  }
  return [...bad];
}

/** "View your application: <url>" has to lead to the client's account. */
function wrongAccountLink(body: string, accountUrl: string): boolean {
  return [...body.matchAll(/https?:\/\/[^\s<>"]*\/account\b[^\s<>"]*/gi)].some(
    (m) => m[0].replace(/[.,;:!?)]+$/, '') !== accountUrl
  );
}

const NOTHING_TO_DO =
  /\bnothing (?:else )?(?:for you|you need|you have) to (?:do|send|find|upload)/i;

/**
 * "No decision yet", in the words of the approved texts. Waiting for the
 * money that follows the decision is something else.
 */
const WAITING_FOR_DECISION = [
  /\bwaiting for((?!\b(payment|funds|money|transfer|refund(?! decision))\b)[^.\n])*\b(decision|decide)\b/i,
  /\bstill waiting to hear from\b/i,
  /\bto decide your application\b/i,
  /\bwhile we wait for the decision\b/i,
  /\bdecision hasn't arrived\b/i,
  /\bhaven't received a decision\b/i,
  /\bstill have no decision\b/i,
];

export const saysWaiting = (body: string): boolean =>
  WAITING_FOR_DECISION.some((r) => r.test(body.replace(/[’‘]/g, "'")));

const WAITING_FOR_FUNDS =
  /\bwaiting for the (funds|money|payment|refund) to arrive\b/i;

export const DECISION_WAITS =
  'A refund decision on this case has not been checked yet: verify and publish it, or reject it, then send this update';

export const OFFICE_REJECTED =
  'The pension office rejected this application, so routine updates have stopped. Write to the client under “DRV rejection” on the claim';

export function dispatchProblems(i: DispatchCheckInput): string[] {
  const problems: string[] = [];
  const body = i.body.replace(/[’‘]/g, "'");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.to))
    problems.push(`The client's e-mail address is not valid: ${i.to}`);
  if (i.expectedTo && i.expectedTo.toLowerCase() !== i.to.toLowerCase())
    problems.push(
      `The client's e-mail address has changed to ${i.to}: reload the case and check it`
    );
  const greeted = /^\s*(?:Hi|Hello|Dear)\s+([^,\n]+),/i.exec(body)?.[1];
  if (greeted && i.clientName.first) {
    const known = plain(`${i.clientName.first} ${i.clientName.last ?? ''}`);
    const words = plain(greeted).split(/[\s.]+/);
    if (!words.some((w) => w.length > 1 && known.split(/[\s-]+/).includes(w)))
      if (!known.includes(plain(greeted)))
        problems.push(
          `The e-mail greets "${greeted}", but the client is ${i.clientName.first}`
        );
  }

  if (i.templateProblem)
    problems.push(`"${i.templateTitle}" does not fit: ${i.templateProblem}`);
  if (hasPlaceholderText(`${i.subject}\n${body}`))
    problems.push(
      'The text still has a placeholder ("TODO", "TBD", "..."): write the text it stands for, or remove it'
    );
  const gap = progressProblem(i.template, body);
  if (gap) problems.push(gap);
  if (i.followUpProblem)
    problems.push(
      `${i.followUpProblem} Correct the date in the text, or the planned step, then send it`
    );
  if (i.nextStepProblem) problems.push(i.nextStepProblem);
  if (i.waitProblem) problems.push(i.waitProblem);
  if (i.decisionOnFile && saysWaiting(body))
    problems.push(
      'The text says we are waiting for the decision, but one is on file: correct the text, then send it'
    );
  if (i.fundsOnFile && WAITING_FOR_FUNDS.test(body))
    problems.push(
      'The text says we are waiting for the money, but a payment is on file: correct the text, then send it'
    );
  if (
    i.heardSinceLast &&
    /haven't received any further correspondence/i.test(body)
  )
    problems.push(
      'The text says that no letter came since our last update, but one did: correct the text, then send it'
    );
  // Routine updates report "no news", whatever staff changed in them.
  if (i.decisionWaiting && (WAITING.includes(i.template) || saysWaiting(body)))
    problems.push(i.officeRejected ? OFFICE_REJECTED : DECISION_WAITS);
  if (i.customerTaskOpen && NOTHING_TO_DO.test(body))
    problems.push(
      'The text says there is nothing to do while a customer task is open'
    );
  if (NAMES_REVIEWER.includes(i.template)) {
    if (!i.reviewer.name || !i.reviewer.role)
      problems.push('Choose the reviewer and their role on this case first');
    else if (!body.includes(i.reviewer.name))
      problems.push(
        `The text does not name the reviewer on this case (${i.reviewer.name})`
      );
  }

  for (const date of staleDates(body, i.today))
    problems.push(`The text still announces ${date}, which has passed`);
  if (i.promisedUpdateDate && i.promisedUpdateDate < i.today)
    problems.push('The promised date of the next update has passed');

  for (const link of invalidLinks(body, i.accountUrl))
    problems.push(`Invalid link: ${link}`);
  if (wrongAccountLink(body, i.accountUrl))
    problems.push("The link to the client's account is not the current one");

  // A routine acknowledgement (E3) sets no date and can go out beside one.
  const other = isRoutineAcknowledgement(i.template)
    ? undefined
    : i.otherDrafts.find(
        (d) => !isRoutineAcknowledgement(d.templateKey as ClientUpdateTemplate)
      );
  if (other)
    problems.push(
      `Another update is waiting on this case (${other.templateKey ?? 'draft'}): send or discard one of the two`
    );

  if (i.newerContacts.length)
    problems.push(
      `A contact with the office (${i.newerContacts[0].contactDate}) was logged after this draft: check the text, then confirm it`
    );
  return problems;
}
