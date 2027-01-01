/** What the claim page and the settings say about paper originals. */
import type { OriginalsAdminState, OriginalsFlow } from './paper-originals-api';

const MISSING: Record<OriginalsFlow['missing'][number], string> = {
  address: 'the postal address of the law firm',
  guide: 'the approved guide',
  start: 'a start day that has come',
};

export const flowText = (flow: OriginalsFlow): string =>
  flow.active
    ? 'On: clients can be asked to post the originals.'
    : `Off: no client is asked to post anything. Missing: ${flow.missing.map((m) => MISSING[m]).join(', ')}.`;

export const PAPER_TEXT = {
  poa: 'Power of attorney',
  payment: 'Payment declaration',
};
export const PAPER_STATE = {
  awaited: 'not received yet',
  received: 'received',
  problem: 'missing or not usable',
};
export const EVENT_TEXT: Record<string, string> = {
  needed: 'Originals needed',
  not_needed: 'Originals not needed',
  asked: 'Client asked by e-mail',
  received: 'Received by the law firm',
  problem: 'Problem reported by the law firm',
  early_receipt: 'Recorded by reference by the law firm',
  receipt_mail: 'Receipt confirmed to the client by e-mail',
};

/** Staff decided, and for the details of today. */
const staffDecided = (s: OriginalsAdminState): boolean =>
  s.decision?.source === 'staff' && !s.decision.lapsed.length;

/** Who decided what, and whether it still counts; null: nobody yet. */
export function decisionText(s: OriginalsAdminState): string | null {
  const d = s.decision;
  if (!d) return null;
  if (d.lapsed.length && d.needed)
    return `Changed since staff decided: ${d.lapsed.join(', ')}. The originals stay needed until you check the office and decide again.`;
  if (d.lapsed.length)
    return `The decision of staff does not count any more. Changed since: ${d.lapsed.join(', ')}. The rule applies again; check the office and decide again.`;
  return d.source === 'staff' ? 'Decided by staff' : 'By the rule';
}

/** The postal receipt e-mail, when somebody has to know. */
export function receiptMailText(s: OriginalsAdminState): string | null {
  const { status, stuck } = s.receiptMail;
  if (stuck)
    return 'The receipt e-mail to the client stopped while it was being sent. Check whether the client got it; it is not sent again by itself.';
  if (status === 'sending') return 'The receipt e-mail is being sent.';
  if (status === 'failed')
    return s.state === 'received'
      ? 'The receipt e-mail to the client was not sent. It is tried again every day.'
      : 'The receipt e-mail to the client was not sent. It waits until both originals are here again.';
  return null;
}

/** Where the claim stands, in one line. */
export function originalsSummary(s: OriginalsAdminState): {
  text: string;
  tone: 'neutral' | 'wait' | 'good' | 'bad';
} {
  if (s.holdsRelease)
    return {
      text: 'DRV Oldenburg-Bremen needs paper originals, and they are not recorded as needed yet: the case cannot go to the law firm',
      tone: 'bad',
    };
  if (!s.needed)
    return s.need === 'check' && !staffDecided(s)
      ? {
          text: 'Check the office: this client may need paper originals',
          tone: 'wait',
        }
      : { text: 'No paper originals needed', tone: 'neutral' };
  if (s.state === 'received')
    return { text: 'Both originals are at the law firm', tone: 'good' };
  if (Object.values(s.papers).includes('problem'))
    return { text: 'Ask the client for a new original', tone: 'bad' };
  if (s.askAgain)
    return {
      text: 'The details changed: send the client the new forms',
      tone: 'bad',
    };
  return {
    text: s.askedAt
      ? 'Waiting for the client’s post'
      : 'The client has not been asked yet',
    tone: 'wait',
  };
}

export const mayAsk = (s: OriginalsAdminState): boolean =>
  s.flow.active && s.needed && !s.posted && s.state !== 'received';

/**
 * What staff can still decide; null: nothing. An office that always needs
 * them leaves only "needed", to confirm it after a change.
 */
export function nextDecision(s: OriginalsAdminState): boolean | null {
  if (s.posted) return null;
  if (s.need === 'required')
    return s.flow.active && !(s.needed && staffDecided(s)) ? true : null;
  return s.needed || s.flow.active ? !s.needed : null;
}

/** Nothing to show: the flow is off and nothing was ever recorded. */
export const hiddenCard = (s: OriginalsAdminState): boolean =>
  !s.holdsRelease && !s.flow.active && !s.decision && !s.history.length;

/** One line each; blank lines are dropped. */
export const addressLines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
