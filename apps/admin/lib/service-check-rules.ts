/**
 * What the "Additional services" screens show, apart from React. Tested in
 * packages/functions/src/utils/service-check-rules.test.ts (this app has no
 * test runner), so import types only.
 */
import type {
  CheckDetail,
  CheckList,
  CheckOutcome,
  CheckRow,
  CheckScheme,
  CheckWork,
  FindingFields,
} from './service-checks-api';

export const LISTS: Record<CheckList, string> = {
  work: 'To do',
  waiting: 'Waiting',
  closed: 'Closed',
};

export const SCHEMES: Record<CheckScheme, string> = {
  unknown: 'Not known yet',
  company_pension: 'Company pension (private)',
  vbl: 'VBL',
  zvk: 'ZVK',
  vddb: 'VddB',
  vddko: 'VddKO',
};

export const OUTCOMES: Record<CheckOutcome, string> = {
  indication: 'Indication of a pension',
  inconclusive: 'Inconclusive',
  more_information: 'More information needed',
  next_step: 'Confirmed next step',
};

const WORK: Record<CheckWork, string> = {
  review: 'Check the documents',
  decision: 'Refund approved: take the next step',
  client_wants: 'Client wants the next step',
  action: 'Next action',
};

type StateFacts = Pick<
  CheckRow,
  'list' | 'work' | 'outcome' | 'nextAction' | 'findingHidden'
>;

export function checkState(c: StateFacts): {
  text: string;
  tone: 'neutral' | 'info' | 'wait' | 'good';
} {
  if (c.list === 'closed') return { text: 'Closed', tone: 'neutral' };
  if (c.findingHidden && c.work !== 'review')
    return { text: 'Finding not shown to the client yet', tone: 'wait' };
  if (c.work === 'action')
    return { text: c.nextAction ?? WORK.action, tone: 'info' };
  if (c.work) return { text: WORK[c.work], tone: 'wait' };
  return {
    text: c.outcome ? `${OUTCOMES[c.outcome]}: waiting` : 'Waiting',
    tone: 'neutral',
  };
}

/** Only a private company pension, and only when something was found. */
export const mayWaitForRefund = (scheme: string, outcome: string): boolean =>
  scheme === 'company_pension' &&
  (outcome === 'indication' || outcome === 'next_step');

export function emptyFinding(c: Pick<CheckRow, 'scheme'>): FindingFields {
  return {
    outcome: 'indication',
    scheme: c.scheme,
    needsDecision: mayWaitForRefund(c.scheme, 'indication'),
    heading: '',
    body: '',
    internalNote: '',
    nextAction: '',
    nextActionOn: '',
  };
}

/** After a change of result or pension: the tick follows when it must. */
export function withChoice(
  f: FindingFields,
  change: Partial<Pick<FindingFields, 'outcome' | 'scheme'>>
): FindingFields {
  const next = { ...f, ...change };
  return {
    ...next,
    needsDecision: mayWaitForRefund(next.scheme, next.outcome),
  };
}

/** The server checks the same; this says it before sending. */
export function findingMissing(f: FindingFields): string | null {
  if (!f.heading.trim() || !f.body.trim()) return 'Write what the client reads';
  if (
    f.scheme === 'unknown' &&
    (f.outcome === 'indication' || f.outcome === 'next_step')
  )
    return 'Choose the pension';
  if (!!f.nextAction.trim() !== !!f.nextActionOn)
    return 'Enter the next action together with its date';
  if (!f.nextActionOn && !f.needsDecision && f.outcome !== 'inconclusive')
    return 'Enter the next action and its date';
  return null;
}

/** The newest entry of the client staff have on the screen. */
export const seenHistoryId = (
  history: Pick<CheckDetail['history'][number], 'id' | 'byClient'>[]
): string | null => history.find((h) => h.byClient)?.id ?? null;

/** What the client can see, and what the button of a new finding does. */
export function clientWords(
  /** The setting is on. */
  clientSees: boolean,
  /** The check itself was shown to them. */
  shown = true
): { note: string | null; publish: string } {
  if (!clientSees)
    return {
      note: 'The client cannot see this yet: “Other refunds from Germany” is off in Settings. A finding you save now stays hidden when it is turned on, until somebody presses “Show to the client”.',
      publish: 'Save the finding',
    };
  return {
    note: shown
      ? null
      : 'The client cannot see this check yet. They see it when you show them a finding.',
    publish: 'Show to the client',
  };
}

/** Where a finding stands; `canShow`: with the button "Show to the client". */
export function findingState(
  c: Pick<CheckDetail, 'clientSees' | 'findingHidden' | 'work'> & {
    findings: Pick<CheckDetail['findings'][number], 'id' | 'shownAt'>[];
  },
  f: Pick<CheckDetail['findings'][number], 'id' | 'shownAt'>
): { text: string; canShow: boolean } {
  if (f.shownAt) return { text: 'Shown to the client', canShow: false };
  return {
    text: 'Not shown to the client',
    canShow:
      c.clientSees &&
      c.findingHidden &&
      c.work !== 'review' &&
      c.findings[0]?.id === f.id,
  };
}

/** What staff must know about the refund before they write to the client. */
export function refundNote(
  r: CheckDetail['refund']
): { text: string; warn: boolean } | null {
  if (r.approved && !r.told)
    return {
      text: 'The refund is approved, but the client has not been told yet. Do not mention the decision. The client’s card changes to “Available now” by itself once they have been told.',
      warn: true,
    };
  if (r.approved)
    return {
      text: 'The refund is approved and the client knows.',
      warn: false,
    };
  if (r.rejected)
    return {
      text: 'The pension office rejected the refund and the client was told. A next step that waits for a positive decision cannot start.',
      warn: true,
    };
  return { text: 'No positive decision about the refund yet.', warn: false };
}

const ACTIONS: Record<string, string> = {
  requested: 'Check requested',
  files_added: 'Files added',
  help_asked: 'Asked for help',
  next_step_wanted: 'Wants to take the next step',
  finding_published: 'Finding shown to the client',
  finding_saved: 'Finding saved, not shown to the client',
  step_recorded: 'Step recorded',
  note: 'Note',
  claim_linked: 'Claim linked',
  claim_unlinked: 'Link to the claim removed',
  closed: 'Closed',
};

export function historyLine(
  h: Pick<CheckDetail['history'][number], 'action' | 'note' | 'byClient' | 'by'>
): string {
  const what = ACTIONS[h.action] ?? h.action.replace(/_/g, ' ');
  const who = h.byClient ? 'client' : (h.by ?? 'former staff member');
  return `${what} (${who})${h.note && h.action !== 'claim_linked' ? `: ${h.note}` : ''}`;
}
