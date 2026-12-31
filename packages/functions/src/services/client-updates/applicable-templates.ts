/**
 * Which client update may be sent on a case, by what is on file (handover
 * v1.2 ch. 04: "Preselect a template supported by events. Let the owner
 * switch between applicable templates"). Pure: no clock, no database.
 */

import {
  CLIENT_UPDATE_TEMPLATES,
  type ClientUpdateTemplate,
  type ContactChannel,
  type ContactType,
  type InfoRequestSource,
} from '../../drizzle/schema/client-updates';
import {
  initialNextUpdateDue,
  isFortnightlyPhase,
  type IsoDate,
} from './schedule';
import type { TemplateVariables } from './templates';

export interface ContactEvidence {
  id: string;
  type: ContactType | string;
  channel: ContactChannel | string;
  contactDate: IsoDate;
  uncertain: boolean;
  infoRequestSource?: InfoRequestSource | string | null;
}

export interface TemplateFacts {
  today: IsoDate;
  submissionDate: IsoDate | null;
  /** Released or assigned to the law firm. */
  handedOver: boolean;
  decisionOnFile: boolean;
  /** A decision nobody has verified yet (internal). */
  decisionWaiting: boolean;
  /** What came is a recorded rejection, no refund decision. */
  officeRejected?: boolean;
  /** Newest first, as listContacts gives them. */
  contacts: ContactEvidence[];
  /** The last finished six-month review; null: none yet. */
  review: { complaintFiled: boolean } | null;
  /** Templates already sent on this case. */
  sent: string[];
}

/** The logged contact a template tells the client about, newest first. */
export function evidenceFor<C extends ContactEvidence>(
  template: ClientUpdateTemplate,
  contacts: C[]
): C | null {
  const find = (ok: (c: C) => boolean) =>
    contacts.find((c) => !c.uncertain && ok(c)) ?? null;
  switch (template) {
    case 'M3A':
      return find((c) => c.type === 'status_enquiry' && c.channel === 'phone');
    case 'M3B':
      return find((c) => c.type === 'status_enquiry' && c.channel !== 'phone');
    case 'M4':
      return find((c) =>
        [
          'office_reply',
          'status_enquiry',
          'written_reminder',
          'info_request',
        ].includes(c.type)
      );
    case 'M5':
      return find((c) => c.type === 'written_reminder');
    case 'M6A':
      return find((c) => c.type === 'complaint');
    case 'E1':
      return find((c) => c.type === 'transfer');
    case 'E2A':
      return find(
        (c) =>
          c.type === 'info_request' &&
          !['file', 'originals_oldenburg'].includes(c.infoRequestSource ?? '')
      );
    case 'E2B':
      return find(
        (c) => c.type === 'info_request' && c.infoRequestSource === 'file'
      );
    case 'OB_ORIGINALS':
      return find(
        (c) =>
          c.type === 'info_request' &&
          c.infoRequestSource === 'originals_oldenburg'
      );
    case 'E3':
      return find((c) => c.type === 'documents_forwarded');
    default:
      return null;
  }
}

const NO_EVIDENCE: Partial<Record<ClientUpdateTemplate, string>> = {
  M3A: 'no successful call to the pension office is logged',
  M3B: 'no written enquiry to the pension office is logged',
  M4: 'no reply or follow-up with the pension office is logged',
  M5: 'no written reminder is logged',
  M6A: 'no complaint is logged; the time waited alone is not enough',
  E1: 'no transfer to another office is logged',
  E2A: 'no information request for the client is logged',
  E2B: 'no information request answered from the file is logged',
  OB_ORIGINALS: 'no request for the signed originals is logged',
  E3: 'no forwarding of documents to the office is logged',
};

/** Templates that tell the client the office has not decided yet. */
export const WAITING: ClientUpdateTemplate[] = [
  'M1',
  'M2',
  'M3_ONWARD',
  'M6B',
  'M6_ONWARD',
];

/** M5 and M6A tell about an event, but also say no decision has come. */
const SAYS_WAITING: ClientUpdateTemplate[] = [...WAITING, 'M5', 'M6A'];

/** For staff, next to the list of templates. */
export const WAITING_HELD =
  'A refund decision waits to be checked: texts that say we are still waiting are not offered until it is published or rejected.';

export const REJECTED_HELD =
  'The pension office rejected this application: texts that say we are still waiting are not offered. Write to the client under “DRV rejection” on the claim.';

/** Why no text may say that we wait for a decision; null: it may. */
export function notWaitingProblem(
  f: Pick<
    TemplateFacts,
    'decisionOnFile' | 'decisionWaiting' | 'officeRejected'
  >
): string | null {
  if (f.decisionOnFile)
    return 'a decision is on file, and this text says we are waiting for one';
  if (!f.decisionWaiting) return null;
  return f.officeRejected
    ? 'the pension office rejected the application, and this text says we are waiting for its decision'
    : 'a refund decision waits to be checked; publish or reject it first';
}

/** Why this template does not fit the case; null: it may be used. */
export function templateProblem(
  template: ClientUpdateTemplate,
  f: TemplateFacts
): string | null {
  const says = SAYS_WAITING.includes(template)
    ? notWaitingProblem({
        ...f,
        // M5 and M6A tell about an event too: they may still go out.
        decisionOnFile: f.decisionOnFile && WAITING.includes(template),
      })
    : null;
  if (says) return says;
  const sixMonths =
    !!f.submissionDate && isFortnightlyPhase(f.submissionDate, f.today);
  switch (template) {
    case 'T1':
      if (f.submissionDate) return 'the application has already been posted';
      return f.handedOver ? null : 'the case is not with the law firm yet';
    case 'M0':
      if (!f.submissionDate) return 'no posting date is recorded';
      if (f.sent.includes('M0')) return 'it was already sent on this case';
      // It announces the first update, 28 days after posting.
      return f.today < initialNextUpdateDue(f.submissionDate)
        ? null
        : 'the first update after posting is already due';
    case 'M1':
    case 'M2':
    case 'M3_ONWARD':
      if (!f.submissionDate) return 'no posting date is recorded';
      if (sixMonths) return 'the case is past six months';
      if (
        template !== 'M3_ONWARD' &&
        f.contacts.some((c) => c.type === 'info_request' && !c.uncertain)
      )
        return 'the office has asked for something, and this text says it has not';
      return null;
    case 'M6_ONWARD':
      return sixMonths ? null : 'six months have not passed yet';
    case 'M6B':
      if (!sixMonths) return 'six months have not passed yet';
      if (evidenceFor('M6A', f.contacts))
        return 'a complaint is logged; use M6A';
      return f.review && !f.review.complaintFiled
        ? null
        : 'the six-month review is not finished yet';
    default: {
      const evidence = evidenceFor(template, f.contacts);
      if (!evidence)
        return evidenceFor(
          template,
          f.contacts.map((c) => ({ ...c, uncertain: false }))
        )
          ? 'the contact it tells about is marked as uncertain'
          : (NO_EVIDENCE[template] ?? 'nothing on file');
      if (
        template === 'M3B' &&
        f.contacts.some(
          (c) =>
            c.type === 'office_reply' &&
            !c.uncertain &&
            c.contactDate >= evidence.contactDate
        )
      )
        return 'the office has already replied; use M4';
      return null;
    }
  }
}

/**
 * The same for a draft that is already there. Two rules only steer the
 * choice of a template: with a decision on file the promised update still
 * goes out (payout spec v1.5: until the payout invitation), with a text
 * staff corrected (send-checks refuses the "still waiting" sentences); and
 * an M0 written late may still be sent. A decision nobody checked holds the
 * draft in send-checks, with its own reason.
 */
export function draftProblem(
  template: ClientUpdateTemplate,
  f: TemplateFacts
): string | null {
  if (f.decisionOnFile && WAITING.includes(template)) return null;
  const facts = { ...f, decisionWaiting: false };
  if (template === 'M0' && f.submissionDate)
    return templateProblem(template, { ...facts, today: f.submissionDate });
  return templateProblem(template, facts);
}

export function applicableTemplates(f: TemplateFacts): ClientUpdateTemplate[] {
  return CLIENT_UPDATE_TEMPLATES.filter((t) => !templateProblem(t, f));
}

/**
 * The scheduled choice, or the general no-news text where it is untrue. A
 * decision nobody checked does not change it: the draft is held, not sent.
 */
export function supportedScheduled(
  chosen: ClientUpdateTemplate,
  f: TemplateFacts
): ClientUpdateTemplate {
  const facts = { ...f, decisionWaiting: false };
  return templateProblem(chosen, facts) && !templateProblem('M3_ONWARD', facts)
    ? 'M3_ONWARD'
    : chosen;
}

/** In these, `date` is the next promised update, not the day of an event. */
export const PROMISE_IN_DATE: ClientUpdateTemplate[] = [
  'T1',
  'M0',
  'M1',
  'M6B',
];

/**
 * The values of a draft carried over to another template. The date promised
 * to the client stays; facts of the logged contact win over what the old
 * text happened to hold.
 */
export function switchVariables(input: {
  from: ClientUpdateTemplate | null;
  to: ClientUpdateTemplate;
  variables: TemplateVariables;
  evidence: TemplateVariables | null;
  /** When the old draft promises no date. */
  fallbackPromise: string | null;
}): TemplateVariables {
  const { from, to, variables, evidence } = input;
  const wasPromise = !!from && PROMISE_IN_DATE.includes(from);
  const promise =
    (wasPromise ? variables.date : variables.customerUpdateDate) ||
    variables.customerUpdateDate ||
    input.fallbackPromise;
  const known = Object.fromEntries(
    Object.entries(evidence ?? {}).filter(([, v]) => v)
  );
  return {
    ...variables,
    ...known,
    customerUpdateDate: promise,
    date: PROMISE_IN_DATE.includes(to)
      ? promise
      : (known.date ?? (wasPromise ? null : variables.date)),
  };
}
