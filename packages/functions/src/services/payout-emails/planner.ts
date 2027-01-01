/**
 * Which payout e-mails and admin tasks are due for a case right now
 * (owner spec "GPR and bAV escrow payouts", 30 Oct 2026: email selection,
 * timing and exception handling, acceptance checks). Pure: the service
 * builds a fresh snapshot immediately before sending, so a changed case
 * (funds arriving while E1B waits, a completed review, a hold) is always
 * re-checked; the e-mail log's event keys make every milestone and every
 * reminder occurrence go out once.
 *
 * GPR follows "Refund decision & payout release" v1.5 (18 Dec 2026,
 * `gated`): nothing reaches the client before the decision is matched to
 * the funds (no E1B, no EM); then one combined invitation E1R per release
 * and its reminder E2R. A missing side is chased by staff alone
 * (payout-flow/refund-documents.ts). CompanyPension keeps
 * the 30 Oct flow.
 *
 * After the signature (screens 5 and 6) GPR counts working days from the
 * signed instruction: day 8 asks the owner to check, day 10 calls for a
 * delay update. The client hears of the actual dispatch only, and of the
 * confirmation once staff published it.
 *
 * Event keys:
 *   E1:<release>        payout invitation, E1R (GPR) or E1A/E1C (one per payout);
 *                       E1P for a payout customer, sent by a person
 *   E1B:<decision>      review-only fallback
 *   RI:<decision>       marker: the review was invited (E1A or E1B)
 *   EM:<release>        missing-decision request
 *   E2:<release>:<n>    payout reminder on day n after the invitation
 *   E2B:<decision>      review reminder before the due date
 *   E3:<release>        authorisation received, payout queued
 *   E4:<release>        transfer sent (E4A own bank, E4B TransferMate;
 *                       GPR v1.6: E4S once the payment summary is saved)
 *   ED:<release>:<date> delay update promising the next one by <date>
 *   E4D:<release>       GPR: sent, confirmation to follow
 *   E5:<release>        arrival check / thank-you
 *   PP:<confirmation>   GPR v1.6: a proof of payment is available
 *   E5T:<release>       GPR: thank-you after the client confirmed receipt
 *   REVIEWINV:<claim>   marker: review invitation sent (once per client)
 */

import type { HoldStep } from '../payout-flow/release-holds';
import type { PayoutTimers } from '../ops-settings';
import type { PayoutTaskKind } from '../../drizzle/schema/payout-emails';
import type { FormalDeadline } from '../payout-flow/deadlines';
import type { OlderPayout } from './older';
import type { PayoutProduct, PayoutTemplate } from './templates';
import {
  businessDayN,
  NO_CLOSURES,
  businessDaysElapsed,
  type Closures,
} from '../working-days';
import {
  addDays,
  diffDays,
  nextWorkingDayOnOrAfter,
  type IsoDate,
} from '../client-updates/schedule';

export interface PlannerDecision {
  id: string;
  /** ATLAES's own receipt of the decision (timers run from here). */
  atlaesReceivedAt: IsoDate;
  /** Verified review due date shown to the client. */
  reviewBy: IsoDate;
  reviewOutcome: 'confirmed' | 'disputed' | null;
  /** Formal objection deadline (DRV decisions); null for bAV. */
  formal: FormalDeadline | null;
}

/** Preparation of a signed payout (spec v1.5, working days). */
export const PREPARATION_CHECK_DAY = 8;
export const PREPARATION_UPDATE_DAY = 10;
/** A receipt or a thank-you later than this (days) would be odd. */
const PROMPT_DAYS = 7;

/** A verified deadline this close counts as short (days). */
export const SHORT_DEADLINE_DAYS = 14;

export interface PlannerRelease {
  id: string;
  status: 'open' | 'signed' | 'cancelled';
  fundsRecordedOn: IsoDate;
  invitedOn: IsoDate | null;
  /** Internal prerequisites done (invoice, Aktenzeichen, ATLAES account). */
  signable: boolean;
  /** Spec v1.5: the published decision is matched to these funds. */
  matched: boolean;
  /** A newer decision came after the match and waits for its check. */
  uncheckedSinceMatch?: boolean;
  /** The day that one came in, if no other task asks for its check. */
  uncheckedTask?: IsoDate | null;
  /** The decision it is matched to. */
  decisionId?: string | null;
  route: 'A' | 'B' | 'C' | null;
  /** Payout lines exist in the law firm's queue. */
  queued: boolean;
  /** Katja's transfer of the client amount (route B: the funding). */
  clientLinePaidOn: IsoDate | null;
  onward: {
    transferDate: IsoDate | null;
    hasReceipt: boolean;
    expectedArrival: IsoDate | null;
  };
  /** Admin-entered expected arrival for a direct payment. */
  expectedArrival: IsoDate | null;
  receiptStatus: 'confirmed' | 'not_received' | null;
  receiptStatusOn?: IsoDate | null;
  signedOn?: IsoDate | null;
  /** Every transfer has a confirmation staff published (before v1.6). */
  confirmed?: boolean;
  /**
   * Handover v1.6: the platform's payment summary for this payout. Only a
   * ready one, which the client can open, lets the e-mail go out.
   */
  summary?: 'pending' | 'ready' | 'failed' | null;
  /** v1.6 §7: proofs of payment staff published (confirmation ids). */
  proofs?: string[];
  /** Day the law firm's queue plans the (last) client transfer for. */
  forecastOn?: IsoDate | null;
  /** The client was told to expect the next update by this day. */
  delayUpdateBy?: IsoDate | null;
  /** Above 1: the client signs again after a bank change. */
  version?: number;
  /** Invited before the reminders on days 3, 7 and 14 (GPR). */
  oldReminders?: boolean;
  /** Payout completed (payout-flow/completion.ts). */
  completed?: boolean;
  /** Hold on this release: what staff do next (null: the client's turn). */
  hold?: {
    step: HoldStep;
    since: IsoDate;
    /** Placed because the law firm clicked "sent" on a stopped transfer. */
    reported?: boolean;
  } | null;
}

/** GPR payouts invited before the launch schedule finish on the old one. */
export const OLD_SIGNING_REMINDERS = {
  reminderDays: [7, 14],
  followUpDays: 30,
} as const;

/** Part of the event keys: a new instruction has its own reminders. */
const instructionKey = (r: Pick<PlannerRelease, 'id' | 'version'>): string =>
  (r.version ?? 1) > 1 ? `${r.id}:v${r.version}` : r.id;

const HOLD_TEXT: Record<Exclude<HoldStep, null>, string> = {
  check:
    'It is not clear whether a transfer is under way. A manager checks with the law firm (and SummitFX) what was sent and records it on the payout. Do not ask the client for new details before that.',
  settle:
    'Part or all of the money has already left. Nothing more is sent until a manager has settled the rest.',
  reopen:
    'Verify the request with the client, then reopen the payout on the case so that the client can enter the new account and sign again.',
  lift: 'The client has signed a new payment instruction. A manager checks it and lifts the hold; until then nothing is transferred.',
};

function holdText(
  step: Exclude<HoldStep, null>,
  since: IsoDate,
  reported: boolean
): string {
  if (!reported)
    return `The client asked for another account and this payout is on hold since ${since}. ${HOLD_TEXT[step]}`;
  const next =
    step === 'reopen'
      ? 'A manager asks the firm whether the money left, answers the report on the payout and then lifts the hold. The client did not ask for anything and does not have to sign again.'
      : HOLD_TEXT[step];
  return `The law firm marked a stopped transfer as sent, so this payout is on hold since ${since}. ${next}`;
}

/** Why a matched payout has no client to invite (ended-claim.ts). */
export type EndedCause = 'rejected' | 'withdrawn';

export function endedText(causes: readonly EndedCause[]): string {
  return causes
    .map((c) =>
      c === 'rejected'
        ? 'the claim is rejected'
        : 'the client withdrew from the contract'
    )
    .join(' and ');
}

export interface PlannerCase {
  claimId: string;
  product: PayoutProduct;
  today: IsoDate;
  /** Latest published decision. */
  decision: PlannerDecision | null;
  /** A client-uploaded decision waits for admin verification. */
  pendingUpload: boolean;
  /**
   * A decision staff recorded that is internal until it is checked. Only
   * its objection deadline matters: nothing goes to the client.
   */
  unchecked?: { id: string; formal: FormalDeadline | null } | null;
  /** Published after `decision`, which the open payout stays with. */
  later?: { id: string; formal: FormalDeadline | null } | null;
  releases: PlannerRelease[];
  payoutHold: boolean;
  /** Nobody can sign (Settings): no e-mail asks for a signature. */
  signingPaused?: boolean;
  /**
   * Gated: the claim is rejected or withdrawn and no manager has decided to
   * invite the client anyway. Such a case is also `signingPaused`.
   */
  endedCauses?: EndedCause[];
  /**
   * First payout of a customer staff created (task 110): the invitation is
   * never sent by the planner, a person presses the button.
   */
  invitedByHand?: boolean;
  /** Contact pause in force (before the next-contact date). */
  contactPaused: boolean;
  /** The decision is known to have gone to the client directly. */
  decisionDirectToClient: boolean;
  /** Event keys already in the e-mail log. */
  sent: ReadonlySet<string>;
  /**
   * Spec v1.5 (GPR): the client hears nothing of the payout until the
   * decision is matched to the funds, then gets one combined invitation.
   */
  gated: boolean;
  /** Gated: SummitFX confirms the dispatch in its portal, not staff. */
  dispatchByPortal?: boolean;
  /**
   * Signed payouts SummitFX may not send any more, because the claim is
   * rejected or withdrawn; only while the portal is on.
   */
  portalStopped?: { releaseId: string; causes: EndedCause[] }[];
  /**
   * Signed payouts with a transfer still open, the client's or our share,
   * that an open contract withdrawal stops; every case type, without those
   * in `portalStopped`.
   */
  withdrawnSigned?: { releaseId: string; clientPaid: boolean }[];
  timers: PayoutTimers;
  /** Rejected, or finished without a payout here: nothing to chase. */
  closed?: boolean;
  /**
   * GPR: receipts from this day on are answered by the review invitation
   * (review-invitation.ts), and by a plain thank-you for those who get none.
   * Before it, or while it is off, the thank-you asks for the review.
   */
  reviewInvitationsFrom?: IsoDate | null;
  /** Closed days besides weekends. */
  closures?: Closures;
  /** From before the update and untouched since (older.ts). */
  older?: OlderPayout | null;
  /** Gated: staff tasks for a missing Bescheid or payment (part C). */
  refundTasks?: {
    key: string;
    releaseId: string | null;
    task: PayoutTaskKind;
    title: string;
    detail: string;
    escalate: boolean;
  }[];
}

export type PlannedAction =
  | {
      kind: 'email';
      template: PayoutTemplate;
      key: string;
      releaseId: string | null;
      /** Further keys this send settles (markers, superseded reminders). */
      alsoKeys: string[];
      /** E1A/E1C: stamp the release's first invitation. */
      marksInvitation?: boolean;
      /** E5: carries the review invitation. */
      inviteReview?: boolean;
      /** Only if the claim gets no review invitation (review-invitation.ts). */
      unlessInvited?: boolean;
      /** E2A/E1A after the review date: the "as soon as possible" text. */
      reviewOverdue?: boolean;
      /** E2R: the review is done, only the signature is open. */
      reviewDone?: boolean;
    }
  | {
      kind: 'task';
      task: PayoutTaskKind;
      key: string;
      releaseId: string | null;
      urgent: boolean;
      detail: string;
      /** Subject of the staff notice; default: task label and client. */
      title?: string;
      /** Shown on the platform only, no mail of any kind. */
      inAppOnly?: boolean;
      /** Tell the team lead, once. */
      escalate?: boolean;
    };

/** Monday to Friday, without the days the company is closed (Settings). */
export const addWorkingDays = (
  date: IsoDate,
  n: number,
  closures: Closures
): IsoDate => businessDayN(date, n, closures);

/** Expected arrival at the client's bank, or null (E5 unscheduled). */
export function expectedArrival(
  r: Pick<PlannerRelease, 'route' | 'expectedArrival' | 'clientLinePaidOn'> & {
    onward: Pick<PlannerRelease['onward'], 'expectedArrival'>;
  },
  timers: PayoutTimers,
  closures: Closures
): IsoDate | null {
  if (r.route === 'B') return r.onward.expectedArrival;
  if (r.expectedArrival) return r.expectedArrival;
  if (r.clientLinePaidOn && timers.directArrivalWorkingDays !== null)
    return addWorkingDays(
      r.clientLinePaidOn,
      timers.directArrivalWorkingDays,
      closures
    );
  return null;
}

type PlanEmail = (
  template: PayoutTemplate,
  key: string,
  releaseId: string | null,
  extra?: Partial<Extract<PlannedAction, { kind: 'email' }>>
) => void;
type PlanTask = (
  kind: PayoutTaskKind,
  key: string,
  detail: string,
  releaseId?: string | null,
  urgent?: boolean
) => void;

/** Day the money left for the client's own bank; funding does not count. */
export function dispatchedOn(
  r: Pick<PlannerRelease, 'route' | 'onward' | 'clientLinePaidOn'>
): IsoDate | null {
  return r.route === 'B' ? r.onward.transferDate : r.clientLinePaidOn;
}

/** Spec v1.5, screens 5 and 6: from the signature to the arrival. */
function planSignedPayout(
  c: PlannerCase,
  r: PlannerRelease,
  email: PlanEmail,
  task: PlanTask
): void {
  const closures = c.closures ?? NO_CLOSURES;
  const has = (key: string) => c.sent.has(key);
  const sentOn = dispatchedOn(r);
  const delay = r.delayUpdateBy ?? null;
  const updateMissed = () => {
    if (delay && delay < c.today)
      task(
        'delay_update_due',
        `delay_due:${r.id}:${delay}`,
        `The client was promised an update on the payout by ${delay}. Check the status and send a new update.`,
        r.id,
        true
      );
  };

  // v1.6 §7: each proof of payment staff publish is announced once; it
  // is usually sent during an investigation, so before that branch.
  for (const id of r.proofs ?? [])
    if (!has(`PP:${id}`)) email('EP', `PP:${id}`, r.id);

  // Under investigation: no completion, confirmation or review request.
  if (r.receiptStatus === 'not_received') {
    task(
      'payment_not_received',
      `not_received:${r.id}${r.receiptStatusOn ? `:${r.receiptStatusOn}` : ''}`,
      'The payment was reported missing or was returned. The client sees “We’re checking your transfer”. Investigate it and set the date of your next update to the client.',
      r.id,
      true
    );
    updateMissed();
    return;
  }

  if (!sentOn) {
    const delayKey = `ED:${r.id}:${delay}`;
    if (!has(`E3:${instructionKey(r)}`)) {
      // The receipt already carries a delay known before the signature.
      if (r.signedOn && diffDays(r.signedOn, c.today) <= PROMPT_DAYS)
        email('E3R', `E3:${instructionKey(r)}`, r.id, {
          alsoKeys: delay ? [delayKey] : [],
        });
      else if (delay && delay >= c.today) email('ED', delayKey, r.id);
    } else if (delay && delay >= c.today) email('ED', delayKey, r.id);

    if (r.route === 'B' && r.clientLinePaidOn && !r.hold && !c.dispatchByPortal)
      task(
        'transfer_record_incomplete',
        `onward:${r.id}`,
        `The law firm funded SummitFX on ${r.clientLinePaidOn}. Record the payment to the client as soon as SummitFX confirms it. The funding alone does not tell the client that the money is on its way.`,
        r.id
      );

    if (delay) return updateMissed();
    if (!r.signedOn) return;
    const day = businessDaysElapsed(r.signedOn, c.today, closures);
    if (day >= PREPARATION_UPDATE_DAY)
      task(
        'delay_update_due',
        `delay_due:${r.id}`,
        `Working day ${PREPARATION_UPDATE_DAY} after the signature (${r.signedOn}) has come and the transfer to the client is not confirmed. Check the status and send the client an update.`,
        r.id,
        true
      );
    else if (day >= PREPARATION_CHECK_DAY)
      task(
        'preparation_check',
        `prep_check:${r.id}`,
        `Working day ${PREPARATION_CHECK_DAY} after the signature (${r.signedOn}) has come and the transfer to the client is not confirmed. Check the status with the law firm${r.route === 'B' ? ' and the payment partner' : ''}.`,
        r.id
      );
    else if (
      r.forecastOn &&
      businessDaysElapsed(r.signedOn, r.forecastOn, closures) >
        PREPARATION_UPDATE_DAY
    )
      task(
        'preparation_check',
        `prep_forecast:${r.id}`,
        `The law firm’s queue plans this transfer for ${r.forecastOn}, later than the usual ${PREPARATION_UPDATE_DAY} working days after the signature (${r.signedOn}). Tell the client early if the wait is likely.`,
        r.id
      );
    return;
  }

  // Sent (handover v1.6, §1–§3): one e-mail, and only once the payment
  // summary is saved and opens in the client's account. A document that
  // failed blocks the e-mail; staff retry it. No e-mail before that.
  if (!has(`E4:${r.id}`)) {
    if (r.summary === 'ready') email('E4S', `E4:${r.id}`, r.id);
    // Evidence staff published under v1.5 (payouts sent before v1.6).
    else if (r.confirmed)
      email('E4R', `E4:${r.id}`, r.id, {
        alsoKeys: has(`E4D:${r.id}`) ? [] : [`E4D:${r.id}`],
      });
    else
      task(
        'summary_pending',
        `summary:${r.id}`,
        r.summary === 'failed'
          ? `The transfer to the client went out on ${sentOn}, but the payment summary could not be created. Open the payout and create it again; the client is e-mailed once it is saved.`
          : `The transfer to the client went out on ${sentOn}, but no payment summary is saved in the client’s account yet. Open the payout and create it; the client is e-mailed once it is saved.`,
        r.id,
        true
      );
  }

  // Feedback is asked for separately, and only after the client confirmed.
  if (r.receiptStatus === 'confirmed') {
    const from = c.reviewInvitationsFrom ?? null;
    const separate = !!from && !!r.receiptStatusOn && r.receiptStatusOn >= from;
    if (
      r.receiptStatusOn &&
      diffDays(r.receiptStatusOn, c.today) <= PROMPT_DAYS &&
      !has(`REVIEWINV:${c.claimId}`)
    )
      email('E5', `E5T:${r.id}`, r.id, {
        ...(separate
          ? { unlessInvited: true, alsoKeys: [`E5:${r.id}`] }
          : {
              inviteReview: true,
              alsoKeys: [`E5:${r.id}`, `REVIEWINV:${c.claimId}`],
            }),
      });
    return;
  }
  const arrival = expectedArrival(r, c.timers, closures);
  if (
    arrival &&
    !r.completed &&
    (has(`E4:${r.id}`) || has(`E4D:${r.id}`)) &&
    c.today >=
      addWorkingDays(arrival, c.timers.arrivalCheckWorkingDays, closures)
  )
    email('E5', `E5:${r.id}`, r.id, { inviteReview: false });
}

export function planPayoutActions(c: PlannerCase): PlannedAction[] {
  const out: PlannedAction[] = [];
  const t = c.timers;
  const has = (key: string) => c.sent.has(key);
  const email = (
    template: PayoutTemplate,
    key: string,
    releaseId: string | null,
    extra: Partial<Extract<PlannedAction, { kind: 'email' }>> = {}
  ) => {
    if (has(key)) return;
    out.push({
      kind: 'email',
      template,
      key,
      releaseId,
      alsoKeys: [],
      ...extra,
    });
  };
  const task = (
    taskKind: PayoutTaskKind,
    key: string,
    detail: string,
    releaseId: string | null = null,
    urgent = false
  ) =>
    out.push({
      kind: 'task',
      task: taskKind,
      key,
      releaseId,
      urgent,
      detail,
    });

  const d = c.decision;
  const live = c.releases.filter((r) => r.status !== 'cancelled');
  const open = live.find((r) => r.status === 'open') ?? null;
  const reviewOpen = !!d && !d.reviewOutcome;
  const reviewPassed = !!d && c.today > d.reviewBy;
  const reviewInvited = !!d && has(`RI:${d.id}`);
  // Gated: the client can review only once a release is matched, and the
  // review date is brought up to date then. Before that it is not "late".
  // An additional award waits for its own release, not for the earlier one.
  const reviewable =
    !c.gated ||
    live.some(
      (r) => r.matched && (!d || !r.decisionId || r.decisionId === d.id)
    );

  // Ended and not decided on: the client is asked for nothing, not even a
  // review. (A signing pause alone leaves the review open.)
  const ended = !!c.endedCauses?.length;

  // 0. Formal objection deadline (spec v1.5): alert staff at once,
  //    whether or not funds have arrived and despite any hold or contact
  //    pause. Internal only: it never opens the payout or causes an e-mail
  //    to the client or the law firm (an admin contacts the firm). Over
  //    once the client confirmed the decision, signed the payout of it
  //    (cases from before v1.5) or the case is closed.
  const paidOut =
    !!d &&
    live.some(
      (r) =>
        r.status === 'signed' &&
        // Without a link (before v1.5) the date decides, as in refundItems.
        (r.decisionId
          ? r.decisionId === d.id
          : !!r.signedOn && r.signedOn >= d.atlaesReceivedAt)
    );
  const deadlines = [
    ...(d && d.reviewOutcome !== 'confirmed' && !paidOut ? [d] : []),
    ...(c.unchecked ? [c.unchecked] : []),
    ...(c.later ? [c.later] : []),
  ];
  for (const { id, formal } of c.closed ? [] : deadlines) {
    if (!formal) continue;
    const { status, date } = formal;
    if (status === 'unverified')
      task(
        'deadline_unverified',
        `deadline_unverified:${id}`,
        'No verified objection deadline is on file for this decision. Check the notification date and the formal objection deadline with Vividius now and record both on the claim.',
        null,
        true
      );
    else if (status === 'passed')
      task(
        'deadline_passed',
        `deadline_passed:${id}:${date}`,
        `The recorded formal objection deadline (${date}) appears to have passed. Clarify the next step with Vividius now.`,
        null,
        true
      );
    else if (date && diffDays(c.today, date) <= SHORT_DEADLINE_DAYS)
      task(
        'deadline_short',
        `deadline_short:${id}:${date}`,
        `The formal objection deadline is ${date}, ${diffDays(c.today, date)} days away, and the client has not confirmed the decision.`,
        null,
        true
      );
  }

  // 1. Payout invitation: decision published, funds matched, calculation
  //    ready, no hold. E1A while the review is outstanding, else E1C.
  //    Gated (GPR): only once the decision is matched to these funds, and
  //    always the one combined invitation E1R.
  let invitationNow = false;
  if (
    open &&
    d &&
    !c.payoutHold &&
    !c.signingPaused &&
    open.signable &&
    !c.contactPaused &&
    (!c.gated || open.matched) &&
    !open.uncheckedSinceMatch
  ) {
    const key = `E1:${open.id}`;
    // Signed before: the client was told to continue when it was reopened.
    if (!has(key) && (open.version ?? 1) === 1 && c.invitedByHand)
      task(
        'invite_payout_customer',
        `invite:${open.id}`,
        'The decision and the payment are matched. Check the name and the e-mail address, then send the invitation on the claim under Payout. It is not sent by itself.',
        open.id
      );
    else if (!has(key) && (open.version ?? 1) === 1) {
      invitationNow = true;
      email(c.gated ? 'E1R' : reviewOpen ? 'E1A' : 'E1C', key, open.id, {
        alsoKeys: reviewOpen ? [`RI:${d.id}`] : [],
        marksInvitation: true,
        reviewOverdue: reviewOpen && reviewPassed,
      });
    }
  }

  // The invitation waits for the check of a newer decision: say so, once.
  if (c.gated && open?.matched && open.uncheckedTask && !open.invitedOn)
    out.push({
      kind: 'task',
      task: 'newer_unchecked',
      key: `newer_unchecked:${open.id}`,
      releaseId: open.id,
      urgent: false,
      detail: `The payout is matched, but a newer decision, recorded on ${open.uncheckedTask}, waits for its check. The client is not invited until then. Verify and publish it, or reject it. This task closes by itself.`,
      inAppOnly: true,
    });

  // Gated: working days from the real arrival, with an escalation.
  for (const { escalate, ...x } of c.refundTasks ?? [])
    out.push({
      kind: 'task',
      ...x,
      escalate,
      urgent: escalate || x.task === 'award_mismatch',
    });

  // 2. Decision published, no funds yet.
  if (d && live.length === 0) {
    const since = diffDays(d.atlaesReceivedAt, c.today);
    const fallbackDue = !c.gated && since >= t.missingFundsDays;
    const lateDue = diffDays(c.today, d.reviewBy) < t.lateReviewDays;
    if (fallbackDue)
      task(
        'missing_funds',
        `missing_funds:${d.id}`,
        `No funds matched ${since} days after the decision was received (${d.atlaesReceivedAt}). Check unmatched receipts and bank records, then follow up with the law firm and the payer.`
      );
    if (reviewOpen && !reviewInvited && (fallbackDue || lateDue)) {
      // Gated: no review-only e-mail; the decision waits for the funds.
      if (!c.contactPaused && !c.gated)
        email('E1B', `E1B:${d.id}`, null, {
          alsoKeys: [`RI:${d.id}`],
          // Never ask for a review by a day that is over.
          reviewOverdue: reviewPassed,
        });
      if (lateDue && reviewable)
        task(
          'review_late_document',
          `review_late:${d.id}`,
          reviewPassed
            ? `The review due date (${d.reviewBy}) has already passed and the client was not yet invited to review.`
            : `The review is due on ${d.reviewBy}, fewer than ${t.lateReviewDays} days away; the decision reached us late.`,
          null,
          true
        );
    }
  }

  // 3. Funds matched, no published decision.
  if (!d && live.length > 0) {
    const first = live[0];
    const since = diffDays(first.fundsRecordedOn, c.today);
    const due = !c.gated && since >= t.missingDecisionDays;
    if (due)
      task(
        'missing_decision',
        `missing_decision:${first.id}`,
        `Funds were matched on ${first.fundsRecordedOn} but no verified decision is on file after ${since} days. Obtain a copy through the law firm or the issuing institution if the client cannot upload it.`,
        first.id
      );
    // Gated: no client contact on funds alone; staff chase the decision.
    if (
      !c.gated &&
      !c.pendingUpload &&
      !c.contactPaused &&
      (due || c.decisionDirectToClient)
    )
      email('EM', `EM:${first.id}`, first.id);
  }

  // 4. Payout reminders on day 7 / 14 after the invitation. Several due
  //    at once (after a pause) → only the latest goes; the rest settle.
  //    GPR (launch handover ch. 08): days 3, 7 and 14; the first one is the
  //    gentle reminder.
  let combinedReview = false;
  const signing =
    c.gated && open?.oldReminders
      ? OLD_SIGNING_REMINDERS
      : { reminderDays: t.reminderDays, followUpDays: t.followUpDays };
  const schedule = [...signing.reminderDays].sort((a, b) => a - b);
  //    Gated: not while the release is held for staff; the client could
  //    neither see the amounts nor sign.
  const canSign =
    !c.payoutHold &&
    !c.signingPaused &&
    !c.contactPaused &&
    (!c.gated || (!!open?.matched && open.signable));
  //    Older payouts: the last one stays due after the follow-up day, if it
  //    was still to come at the update. The hold kept it back (older.ts).
  const since = c.older?.since ?? null;
  const keptBack =
    !!since &&
    !!open?.invitedOn &&
    addDays(open.invitedOn, signing.followUpDays) > since;
  let reminderOnHold = false;
  if (open && open.invitedOn && canSign) {
    const elapsed = diffDays(open.invitedOn, c.today);
    const due = schedule.filter(
      (n) =>
        n > 0 &&
        n < signing.followUpDays &&
        elapsed >= n &&
        (elapsed < signing.followUpDays || keptBack)
    );
    const latest = due[due.length - 1];
    if (latest !== undefined && !has(`E2:${instructionKey(open)}:${latest}`)) {
      const earlier = due
        .filter((n) => n !== latest)
        .map((n) => `E2:${instructionKey(open)}:${n}`);
      reminderOnHold = !!c.older?.onHold;
      const reviewReminderDue =
        reviewOpen &&
        !reviewPassed &&
        diffDays(c.today, d!.reviewBy) <= t.reviewReminderDaysBefore;
      combinedReview = reviewReminderDue;
      email(
        c.gated
          ? latest === schedule[0] && !open.oldReminders
            ? 'E2G'
            : 'E2R'
          : reviewOpen
            ? 'E2A'
            : 'E2C',
        `E2:${instructionKey(open)}:${latest}`,
        open.id,
        {
          alsoKeys: [
            ...earlier,
            ...(reviewReminderDue ? [`E2B:${d!.id}`] : []),
          ],
          reviewOverdue: reviewOpen && reviewPassed,
          reviewDone: !reviewOpen,
        }
      );
    }
  }

  // 5. Review reminder before the due date (never with a past date; an
  //    overdue review goes to admin instead).
  if (
    d &&
    reviewOpen &&
    !reviewPassed &&
    !combinedReview &&
    !invitationNow &&
    reviewInvited &&
    reviewable &&
    !ended &&
    !c.contactPaused &&
    diffDays(c.today, d.reviewBy) <= t.reviewReminderDaysBefore
  )
    email('E2B', `E2B:${d.id}`, null);

  // 6. Review due date passed: urgent admin task; silence is no acceptance.
  if (d && reviewOpen && reviewPassed && reviewable && !ended)
    task(
      'review_overdue',
      `review_overdue:${d.id}`,
      `The client has not reviewed the decision; the review was due on ${d.reviewBy}. Silence is not acceptance.${
        c.older?.onHold && since && d.reviewBy >= since && !has(`E2B:${d.id}`)
          ? ' The client got no reminder by e-mail: e-mails about payouts from before the update are on hold.'
          : ''
      }`,
      null,
      true
    );

  // Not invited (or not reminded) because the case has ended: staff decide.
  if (c.gated && open?.matched && ended)
    task(
      'ended_claim_payout',
      `ended_claim_payout:${open.id}:${c.endedCauses!.join('+')}`,
      `The payout is matched, but ${endedText(c.endedCauses!)}. ${
        open.invitedOn
          ? `The client was invited on ${open.invitedOn} and gets no reminders now.`
          : 'The client is not invited.'
      } Decide whether to invite the client. A manager can do that on the case under Escrow payout, with a reason. Close this task if the client is not to be invited.`,
      open.id,
      true
    );

  // Signed, but gone from SummitFX's portal for the same reason.
  for (const { releaseId, causes } of c.portalStopped ?? [])
    out.push({
      kind: 'task',
      task: 'ended_claim_payout',
      key: `ended_claim_payout:${releaseId}:signed:${causes.join('+')}`,
      releaseId,
      urgent: true,
      inAppOnly: true,
      detail: `The payout is signed, but ${endedText(causes)}. SummitFX no longer sees it in the payment portal and must not send it. Decide what happens with the money. If the payout is to go on, settle the withdrawal or the rejection on the claim; SummitFX then sees it again.`,
    });

  // Signed, and the law firm may not send it either.
  for (const { releaseId, clientPaid } of c.withdrawnSigned ?? [])
    out.push({
      kind: 'task',
      task: 'ended_claim_payout',
      key: `ended_claim_payout:${releaseId}:signed:withdrawn`,
      releaseId,
      urgent: true,
      inAppOnly: true,
      detail: `${
        clientPaid
          ? 'The client has been paid, but our share is still open and the client withdrew from the contract. The law firm sees our share as on hold and cannot record it.'
          : 'The payout is signed, but the client withdrew from the contract. The law firm sees it as on hold and nobody can record a payment.'
      } Settle the withdrawal on the claim, or let the payout go on: a manager can do that on the case under Escrow payout, with a reason.`,
    });

  // 7. Still no signature (GPR: day 21): one personal follow-up. GPR: not
  //    while the client could not sign or must not be contacted.
  if (
    open &&
    open.invitedOn &&
    (c.gated ? canSign : !c.signingPaused) &&
    diffDays(open.invitedOn, c.today) >= signing.followUpDays
  )
    task(
      'no_signature',
      `no_signature:${instructionKey(open)}`,
      `The payment instruction is still unsigned ${diffDays(open.invitedOn, c.today)} days after the payout invitation. Contact the client personally and set the next contact date.${
        reminderOnHold
          ? ' The last reminder by e-mail did not go out: e-mails about payouts from before the update are on hold (Settings, After the update).'
          : ''
      }`,
      open.id
    );

  // A bank change after signing waits for staff (one task per step).
  for (const r of live)
    if (r.hold?.step)
      task(
        'bank_change_hold',
        `bank_change:${instructionKey(r)}:${r.hold.step}:${r.hold.since}`,
        holdText(r.hold.step, r.hold.since, !!r.hold.reported),
        r.id,
        true
      );

  for (const r of live) {
    if (r.status !== 'signed') continue;
    if (c.gated) {
      planSignedPayout(c, r, email, task);
      continue;
    }
    // 8. E3 once the signed instruction is stored and the payout queued.
    if (r.queued && !r.clientLinePaidOn) email('E3', `E3:${r.id}`, r.id);

    // 9. Transfer e-mails.
    if (r.route === 'B') {
      const o = r.onward;
      const complete = !!(o.transferDate && o.hasReceipt && o.expectedArrival);
      if (complete) email('E4B', `E4:${r.id}`, r.id);
      else if (r.clientLinePaidOn)
        task(
          'transfer_record_incomplete',
          `onward:${r.id}`,
          `The law firm funded SummitFX on ${r.clientLinePaidOn}. Record the onward payment: final amount and currency, transfer date, expected arrival and the client's transfer receipt (E4B waits for all of them).`,
          r.id
        );
    } else if (r.clientLinePaidOn) {
      // Working-day rule: weekend payments are notified on Monday.
      if (c.today >= nextWorkingDayOnOrAfter(r.clientLinePaidOn))
        email('E4A', `E4:${r.id}`, r.id);
    }

    // 10. Arrival check, never from the TransferMate funding date.
    if (r.receiptStatus === 'not_received') {
      task(
        'payment_not_received',
        `not_received:${r.id}`,
        'The client reported that the payment has not arrived. Investigate the transfer; review invitations stay stopped until it is resolved.',
        r.id,
        true
      );
      continue;
    }
    const arrival = expectedArrival(r, t, c.closures ?? NO_CLOSURES);
    if (
      arrival &&
      has(`E4:${r.id}`) &&
      c.today >=
        addWorkingDays(
          arrival,
          t.arrivalCheckWorkingDays,
          c.closures ?? NO_CLOSURES
        )
    ) {
      const inviteReview = !has(`REVIEWINV:${c.claimId}`);
      email('E5', `E5:${r.id}`, r.id, {
        inviteReview,
        alsoKeys: inviteReview ? [`REVIEWINV:${c.claimId}`] : [],
      });
    }
  }

  return out;
}
