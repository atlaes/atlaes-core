/**
 * Where a claim is in the Claims list (handover v1.2 ch. 02, "Claims"): one
 * view per claim, with the stage and the reason staff read. Pure;
 * services/claims-list/index.ts loads the facts and does the counting.
 *
 * The order of the checks is the rule. What happened last wins: money or a
 * decision before the posting, the posting before the release, the release
 * before the preparation.
 */

import type { EndedState } from '../claim-ended';
import type { EligibilityKind } from '../../drizzle/schema/eligibility-decisions';
import {
  SUBMISSION_HOLD_LABELS,
  type ClaimCaseType,
  type ClaimSubmissionHold,
} from '../../drizzle/schema/claims';
import { formatLongDate } from '../client-updates/schedule';
import type { IsoDate } from '../payout-flow/deadlines';
import type { IdentityPhase } from '../../utils/identity-window-rules';
import {
  DISPOSITION_LABELS,
  REASON_LABELS,
  type Disposition,
  type NextAction,
  type RejectionReason,
} from '../../utils/rejections';

/** The views beside "All claims". `intake` is shown inside "All" only. */
export const CLAIM_VIEWS = [
  'intake',
  'preparation',
  'eligibility',
  'vividius',
  'office',
  'payout',
  'closed',
] as const;
export type ClaimView = (typeof CLAIM_VIEWS)[number];

/** How a claim ended; the filter of the view "Closed". */
export const CLOSED_KINDS = [
  'completed',
  'withdrawn',
  'ineligible',
  'rejected',
  'other',
] as const;
export type ClosedKind = (typeof CLOSED_KINDS)[number];

/** Who has to act before the claim moves on. */
export type WaitingOn =
  | 'client'
  | 'atlaes'
  | 'law_firm'
  | 'office'
  | 'summitfx'
  | null;

export interface RejectionFacts {
  state: 'possible' | 'recorded';
  reason: RejectionReason | null;
  nextAction: NextAction | null;
  resubmitFrom: IsoDate | null;
  decisionDate: IsoDate | null;
  disposition: Disposition | null;
  objectionDeadline: IsoDate | null;
  /** An objection that was filed; 'resolved' once its outcome is known. */
  objection: 'submitted' | 'resolved' | null;
  /** Why an objection keeps the claim from being filed again; null: none. */
  blocksRefiling: string | null;
}

export type TransferStage =
  | 'not_sent'
  | 'part_sent'
  | 'funding'
  | 'sent'
  | 'not_received'
  | 'done';

export interface ReleaseFacts {
  matched: boolean;
  signedOn: IsoDate | null;
  method: 'SEPA' | 'SWIFT' | 'FX';
  transfer: TransferStage;
  /** A stop on this payout; the reason when one was entered. */
  held: { reason: string | null } | null;
  /** A payment that came back and is not settled. */
  returned: boolean;
}

export interface MoneyFacts {
  decisionOn: IsoDate | null;
  fundsOn: IsoDate | null;
  /** From the list "Missing funds or Bescheid". */
  missing: {
    kind: 'decision' | 'payment' | 'reconcile';
    since: IsoDate;
    /** The client uploaded a decision nobody has checked. */
    unverifiedUpload: boolean;
  } | null;
  /** The payout staff have to look at first; null: none yet. */
  release: ReleaseFacts | null;
  /** The hold on the whole case. */
  caseHold: { reason: string | null } | null;
  /** Open payout alerts. */
  alerts: number;
}

export interface ClaimFacts {
  today: IsoDate;
  status: string;
  /** A payout customer (claims.payout_only): ATLAES files nothing. */
  payoutOnly: boolean;
  caseType: ClaimCaseType;
  route: 'law_firm' | 'direct';
  ended: EndedState | null;
  /** The last eligibility entry. */
  eligibility: EligibilityKind | null;
  stopReason: string | null;
  submissionHold: ClaimSubmissionHold | null;
  reviewStatus: string | null;
  fileFrom: IsoDate | null;
  /** Papers the client still has to send after the order. */
  missingPapers: string[];
  /** Null: no identity step that opens later. */
  identity: IdentityPhase | null;
  identityOpensOn: IsoDate | null;
  /** Requests to the client, oldest first. */
  requests: { title: string; state: 'open' | 'received' }[];
  /** The open stop for a correction. */
  correction: {
    reason: string;
    /** The firm has a copy and has not said whether it was posted. */
    askFirm: boolean;
  } | null;
  /** Taken back from the firm, with or without a correction on record. */
  stopped: boolean;
  releasedOn: IsoDate | null;
  downloadedOn: IsoDate | null;
  /** The last release to the firm came after the rejection was recorded. */
  releasedAgain: boolean;
  postedOn: IsoDate | null;
  /** Staff say it went out, without a day. */
  sentUndated: boolean;
  /** A lettershop job was started and never confirmed. */
  lettershopUnclear: boolean;
  /** bAV: the provider answered the law firm. */
  answered: boolean;
  /** bAV: the payment by the provider is recorded. */
  providerPaid: boolean;
  office: string | null;
  rejection: RejectionFacts | null;
  money: MoneyFacts;
  /** The client has another refund claim that is still open. */
  reapplied: boolean;
}

export interface Placement {
  view: ClaimView;
  stage: string;
  reason: string | null;
  waitingOn: WaitingOn;
  /** View "Closed" only. */
  closedAs: ClosedKind | null;
  /** Closed, but something is still going on: an objection, a late problem. */
  stillOpen: string | null;
}

const day = (d: IsoDate) => formatLongDate(d);
const list = (parts: (string | null | false | undefined)[]) =>
  parts.filter(Boolean).join(' · ') || null;

/** Not submitted; `ready` comes from old records only. */
export const isIntake = (status: string): boolean =>
  ['draft', 'ready'].includes(status);

const at = (
  view: ClaimView,
  stage: string,
  waitingOn: WaitingOn,
  ...reason: (string | null | false | undefined)[]
): Placement => ({
  view,
  stage,
  waitingOn,
  reason: list(reason),
  closedAs: null,
  stillOpen: null,
});

// ------------------------------------------------------------------- closed

/** An objection nobody has decided on, or one that was filed. */
function openObjection(r: RejectionFacts | null, today: IsoDate) {
  if (r?.state !== 'recorded' || r.objection === 'resolved') return null;
  if (r.objection === 'submitted')
    return DISPOSITION_LABELS.objection_submitted;
  if (r.disposition === 'no_objection' || !r.objectionDeadline) return null;
  return r.objectionDeadline >= today
    ? `Objection possible until ${day(r.objectionDeadline)}`
    : `Objection deadline passed on ${day(r.objectionDeadline)}, not decided`;
}

function latePayoutProblem({ release, missing, alerts, caseHold }: MoneyFacts) {
  if (release?.returned) return 'A payment came back';
  if (release?.transfer === 'not_received')
    return 'The client reports the payment as missing';
  if (missing?.kind === 'payment') return 'The payment is missing';
  if (missing?.kind === 'decision') return 'The decision (Bescheid) is missing';
  if (missing) return 'Decision and payment do not match yet';
  if (alerts || caseHold || release?.held) return 'Open payout problem';
  return null;
}

/** How a claim ended; null: it goes on. */
export function closedKind(
  f: Pick<ClaimFacts, 'ended' | 'status' | 'eligibility' | 'stopReason'> & {
    rejection: Pick<RejectionFacts, 'state'> | null;
  }
): ClosedKind | null {
  return f.ended === 'withdrawn' || f.status === 'withdrawn'
    ? 'withdrawn'
    : f.ended === 'completed'
      ? 'completed'
      : f.ended !== 'rejected'
        ? null
        : f.eligibility === 'closed_ineligible'
          ? 'ineligible'
          : f.eligibility === 'closed_office_rejection' ||
              f.rejection?.state === 'recorded'
            ? 'rejected'
            : ['client_stopped', 'withdrawal'].includes(f.stopReason ?? '')
              ? 'withdrawn'
              : 'other';
}

function closed(f: ClaimFacts): Placement | null {
  const kind = closedKind(f);
  if (!kind) return null;
  const gpr = f.caseType === 'drv_refund';
  const { stage, reason } = {
    completed: { stage: 'Completed', reason: null },
    withdrawn: {
      stage: 'Withdrawn by the client',
      reason: null,
    },
    ineligible: { stage: 'Not eligible', reason: 'Closed by ATLAES' },
    rejected: {
      stage: gpr ? 'Rejected by the pension office' : 'Rejected',
      reason: f.rejection?.reason ? REASON_LABELS[f.rejection.reason] : null,
    },
    other: { stage: 'Rejected', reason: null },
  }[kind];
  return {
    ...at('closed', stage, null, reason),
    closedAs: kind,
    stillOpen: list([
      f.submissionHold === 'withdrawal_received' &&
        'The withdrawal still has to be processed',
      openObjection(f.rejection, f.today),
      f.reapplied && kind !== 'completed' && 'The client has a new claim',
      latePayoutProblem(f.money),
    ]),
  };
}

// ------------------------------------------------------------------- payout

function payout(f: ClaimFacts): Placement | null {
  const { release: r, missing, decisionOn, fundsOn, caseHold } = f.money;
  const gpr = f.caseType === 'drv_refund';
  if (!gpr)
    return f.providerPaid
      ? at('payout', 'Paid by the provider', 'atlaes', 'Check and complete')
      : null;
  // A decision that was noted when a rejection arrived awards nothing; one
  // that came after the claim was sent again does.
  const rejection = f.rejection?.state === 'recorded' ? f.rejection : null;
  const awarded =
    !rejection ||
    (sentAgain(f, rejection) && decisionOn && decisionOn > f.postedOn!)
      ? decisionOn
      : null;
  if (!r && !missing && !fundsOn && !awarded) return null;

  // First what stops the payment, then what is missing for it.
  if (r?.returned)
    return at('payout', 'Payment came back', 'atlaes', r.held?.reason);
  if (r?.transfer === 'not_received')
    return at(
      'payout',
      'Under investigation',
      'atlaes',
      'Payment not received'
    );
  const hold = caseHold ?? r?.held;
  const settled = r?.transfer === 'sent' || r?.transfer === 'done';
  if (hold && !settled)
    return at('payout', 'Payout on hold', 'atlaes', hold.reason);
  if (missing?.kind === 'decision')
    return at(
      'payout',
      'Bescheid missing',
      missing.unverifiedUpload ? 'atlaes' : 'office',
      `Payment received on ${day(missing.since)}`,
      missing.unverifiedUpload && 'Check the file the client uploaded'
    );
  if (missing?.kind === 'payment')
    return at(
      'payout',
      'Funds missing',
      'office',
      `Decision received on ${day(missing.since)}`
    );
  if (missing)
    return at(
      'payout',
      'Decision and payment to be matched',
      'atlaes',
      `Payment received on ${day(missing.since)}`
    );
  if (!r)
    return f.route === 'direct'
      ? at(
          'payout',
          'Decision received',
          'office',
          'The pension office pays the client directly'
        )
      : at(
          'payout',
          awarded && fundsOn ? 'Decision and funds noted' : 'Decision received',
          'atlaes',
          'No payout on record yet'
        );
  if (!r.signedOn)
    return at(
      'payout',
      'Payment instruction (ZE) pending',
      'client',
      'The client has to confirm the account and sign'
    );
  const signed = `ZE signed on ${day(r.signedOn)}`;
  switch (r.transfer) {
    case 'not_sent':
      return at('payout', 'Awaiting Vividius transfer', 'law_firm', signed);
    case 'part_sent':
      return at(
        'payout',
        r.method === 'FX' ? 'Partially funded' : 'First transfer sent',
        'law_firm',
        signed
      );
    case 'funding':
      return at('payout', 'Awaiting SummitFX dispatch', 'summitfx', signed);
    case 'sent':
      return at('payout', 'Transfer sent', 'client', 'Receipt not confirmed');
    default:
      return at('payout', 'Paid out', 'atlaes', 'The claim can be completed');
  }
}

// ---------------------------------------------------------------- rejection

/** Sent again after the decision: the rejection is history. */
export function sentAgain(f: ClaimFacts, r: RejectionFacts): boolean {
  return !!f.postedOn && !!r.decisionDate && f.postedOn > r.decisionDate;
}

function rejected(f: ClaimFacts): Placement | null {
  const r = f.rejection;
  if (r?.state !== 'recorded' || sentAgain(f, r)) return null;
  const why = r.reason && REASON_LABELS[r.reason];
  const objection = openObjection(r, f.today);
  if (f.releasedAgain && !f.stopped) {
    const again = atFirm(f, 'New application');
    if (again)
      return {
        ...again,
        reason: list([again.reason, r.blocksRefiling ?? objection]),
      };
  }
  // Announced only when nothing about an objection stops it.
  const files = r.nextAction === 'schedule_resubmission' && !!r.resubmitFrom;
  if (files && !r.blocksRefiling && r.resubmitFrom)
    return r.resubmitFrom > f.today
      ? at(
          'eligibility',
          'Waiting for resubmission',
          null,
          `New application possible from ${day(r.resubmitFrom)}`,
          why,
          objection
        )
      : at(
          'preparation',
          'New application to prepare',
          'atlaes',
          `Possible since ${day(r.resubmitFrom)}`,
          why,
          objection
        );
  const [stage, waitingOn]: [string, WaitingOn] =
    r.objection === 'submitted'
      ? ['Objection submitted', 'office']
      : r.objection === 'resolved'
        ? ['Objection decided', 'atlaes']
        : files
          ? ['Rejected: objection under review', 'atlaes']
          : r.nextAction === 'request_evidence'
            ? ['Rejected: evidence needed', 'client']
            : r.nextAction === 'refer'
              ? ['Rejected: decision being assessed', 'atlaes']
              : ['Rejected: to be explained to the client', 'atlaes'];
  return at(
    'office',
    stage,
    waitingOn,
    why,
    files && r.objection !== 'submitted' ? r.blocksRefiling : null,
    stage === 'Objection submitted' ? null : objection
  );
}

// -------------------------------------------------- posted, and before that

const holdLabel = (f: ClaimFacts) =>
  f.submissionHold && SUBMISSION_HOLD_LABELS[f.submissionHold];

function posted(f: ClaimFacts): Placement | null {
  if (!f.postedOn && !f.sentUndated) return null;
  const since = f.postedOn
    ? `Sent on ${day(f.postedOn)}`
    : 'Sent, the day is not recorded';
  if (f.caseType !== 'drv_refund')
    return f.answered
      ? at('office', 'The provider has answered', 'atlaes', since, holdLabel(f))
      : at(
          'office',
          f.caseType === 'bav_cashout'
            ? 'Waiting for the provider'
            : 'Waiting for the pension fund',
          'office',
          since,
          holdLabel(f)
        );
  if (f.rejection?.state === 'possible')
    return at('office', 'Possible rejection to check', 'atlaes', since);
  if (f.correction)
    return at(
      'office',
      'Correction after posting',
      'atlaes',
      f.correction.reason,
      since
    );
  const request = f.requests.find((r) => r.state === 'open');
  return request
    ? at('office', 'Documents needed', 'client', request.title, since)
    : at('office', 'Waiting for the decision', 'office', since);
}

/**
 * With the law firm: released, and not posted yet. A claim on the direct
 * route is never there, whatever dates an old record carries.
 */
function atFirm(f: ClaimFacts, what?: string): Placement | null {
  if (f.route !== 'law_firm' || !f.releasedOn) return null;
  const stage = f.downloadedOn
    ? 'Downloaded, not posted'
    : 'Released, not downloaded';
  return at(
    'vividius',
    what ? `${what}: ${stage.toLowerCase()}` : stage,
    'law_firm',
    `Released on ${day(f.releasedOn)}`,
    f.downloadedOn && `downloaded on ${day(f.downloadedOn)}`,
    holdLabel(f)
  );
}

/** The name of the A1002 in `missingPapers`. */
export const A1002_PAPER = 'A1002 (identity confirmation)';

/**
 * What the client owes, or what came back and has to be checked. The words
 * are those of `documentStatus` (utils/client-reminder-rules.ts). Not asked
 * before the identity step is open: the callers look at `identity` first.
 */
function owed(f: ClaimFacts): Placement | null {
  const open = f.requests.filter((r) => r.state === 'open');
  const names = [...f.missingPapers, ...open.map((r) => r.title)];
  if (f.reviewStatus === 'changes_requested')
    return at(
      'preparation',
      'Correction requested',
      'client',
      ...(names.length ? names : ['The client has to correct something'])
    );
  if (names.length)
    return at(
      'preparation',
      names.every((n) => n === A1002_PAPER)
        ? 'Identity confirmation pending'
        : 'Documents needed',
      'client',
      ...names
    );
  const back = f.requests.filter((r) => r.state === 'received');
  return back.length
    ? at(
        'preparation',
        'Check what the client sent',
        'atlaes',
        ...back.map((r) => r.title)
      )
    : null;
}

function waitsForFiling(f: ClaimFacts): Placement | null {
  if (!f.fileFrom || f.fileFrom <= f.today) return null;
  const from = `Can be filed from ${day(f.fileFrom)}`;
  const stage = 'Waiting for the filing date';
  if (f.identity === 'review')
    return at('eligibility', 'Reported change to check', 'atlaes', from);
  if (f.identity === 'waiting')
    return at(
      'eligibility',
      stage,
      null,
      from,
      f.identityOpensOn && `A1002 opens on ${day(f.identityOpensOn)}`
    );
  if (f.identity === 'questions')
    return at(
      'eligibility',
      'Client to confirm their details',
      'client',
      from,
      'A1002 follows'
    );
  const item = owed(f);
  return item
    ? at('eligibility', item.stage, item.waitingOn, item.reason, from)
    : at('eligibility', stage, null, from, holdLabel(f));
}

function preparation(f: ClaimFacts): Placement {
  if (f.eligibility === 'requested')
    return at('preparation', 'Eligibility being reviewed', 'atlaes');
  if (f.submissionHold)
    return at('preparation', 'On hold', 'atlaes', holdLabel(f));
  if (f.identity === 'review')
    return at('preparation', 'Reported change to check', 'atlaes');
  if (f.identity === 'questions')
    return at(
      'preparation',
      'Client to confirm their details',
      'client',
      'A1002 follows'
    );
  const item = owed(f);
  if (item) return item;
  if (f.route === 'direct')
    return at(
      'preparation',
      'To be submitted',
      'atlaes',
      f.lettershopUnclear &&
        'A lettershop job was started and not confirmed. Check it before sending again'
    );
  return f.reviewStatus === 'approved'
    ? at('preparation', 'Ready for release', 'atlaes', 'ATLAES check done')
    : at('preparation', 'ATLAES check', 'atlaes', 'Not checked yet');
}

export function placeClaim(f: ClaimFacts): Placement {
  const ended = closed(f);
  if (ended) return ended;
  if (isIntake(f.status))
    return at('intake', 'Application not finished', 'client');
  const paying = payout(f);
  // Nothing to prepare, release or post, also before its payment is booked
  // and after it was taken back.
  if (f.payoutOnly)
    return (
      paying ??
      at('payout', 'Payout customer', 'atlaes', 'No payment assigned yet')
    );
  const later = paying ?? rejected(f) ?? posted(f);
  if (later) return later;
  if (f.stopped)
    return at(
      'preparation',
      'On hold for a correction',
      f.correction?.askFirm ? 'law_firm' : 'atlaes',
      f.correction?.reason,
      f.correction?.askFirm && 'The law firm has to say whether it was posted'
    );
  return atFirm(f) ?? waitsForFiling(f) ?? preparation(f);
}
