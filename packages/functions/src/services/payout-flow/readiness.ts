/**
 * Payout readiness (owner spec "Refund decision & payout release" v1.5,
 * 18 Dec 2026, §A "When to open the flow"). Pure.
 *
 * A GPR release opens to the client only when the published decision is
 * matched to its escrow credit. Before that nothing of the payout reaches
 * the client: no e-mail, task, banner or screen, and a saved link stays
 * closed. Matching is automatic when the decision amount equals the
 * credit to the cent and nothing is ambiguous; everything else waits for
 * staff to confirm the match in the admin. CompanyPension (bAV) keeps the
 * 30 Oct 2026 escrow flow, where decision and funds open independently.
 */

import { isDirectDrvRefund, type RouteRow } from '../drv-pack/route';
import { awardState } from './additional-award';

export interface ReadinessClaim extends RouteRow {
  caseType: string | null;
}

export interface ReadinessDecision {
  id: string;
  refundAmountEur: string | number | null;
  publishedAt: Date | null;
  createdAt?: Date | null;
  /** Further decision: what its amount stands for (0056). */
  awardBasis?: string | null;
  priorAwardEur?: string | number | null;
  /** The manager who recorded them (0066). */
  awardApprovedBy?: string | null;
}

export interface ReadinessRelease {
  id: string;
  status: string;
  amountReceivedEur: string | number;
  decisionId: string | null;
  matchedAt: Date | null;
  signedAt?: Date | null;
  /** Stopped: the credit may belong elsewhere (wrong-assignment.ts). */
  assignmentStoppedAt?: Date | null;
}

/**
 * GPR escrow payouts wait for the match. Not gated: bAV, and the direct
 * route (the DRV pays the client, so there are no escrow funds to match;
 * the decision alone opens its review).
 */
export function readinessGated(claim: ReadinessClaim): boolean {
  return claim.caseType !== 'bav_cashout' && !isDirectDrvRefund(claim);
}

/** Staff paused contact, until the next contact date if there is one. */
export function isContactPaused(
  claim: { contactPausedAt: Date | null; nextContactDate: string | null },
  today: string
): boolean {
  return (
    !!claim.contactPausedAt &&
    (!claim.nextContactDate || today < claim.nextContactDate)
  );
}

const cents = (v: string | number) => Math.round(Number(v) * 100);

/** Decision amount and credit agree to the cent. */
export function amountsMatch(
  decisionEur: string | number | null,
  receivedEur: string | number
): boolean {
  if (decisionEur === null || decisionEur === '') return false;
  if (!Number.isFinite(Number(decisionEur))) return false;
  return cents(decisionEur) === cents(receivedEur);
}

/**
 * The release the published decision can be matched to without staff, or
 * null. Ambiguity goes to staff: more than one open release waiting, a
 * decision already paid out by another live release, a missing or
 * different amount, a further decision whose amount nobody explained.
 */
export function autoMatchTarget<R extends ReadinessRelease>(
  decision: ReadinessDecision | null,
  releases: R[]
): R | null {
  if (!decision || !decision.publishedAt) return null;
  const live = releases.filter((r) => r.status !== 'cancelled');
  if (live.some((r) => r.decisionId === decision.id && r.matchedAt))
    return null;
  const waiting = live.filter((r) => r.status === 'open' && !r.matchedAt);
  if (waiting.length !== 1) return null;
  const [r] = waiting;
  const { payableEur } = awardState(decision, live);
  return amountsMatch(payableEur, r.amountReceivedEur) ? r : null;
}

/**
 * The payout is stopped because its credit may belong elsewhere, or belongs
 * to a sender who paid twice; the latter also after it was sent in full
 * (wrong-assignment.ts). Whatever ends another hold leaves `heldAt` as long
 * as this is true; only that service ends this stop.
 */
export const isStoppedByAssignment = (
  release: Pick<ReadinessRelease, 'assignmentStoppedAt'>
): boolean => !!release.assignmentStoppedAt;

/** The client may see and act on this release. */
export function releaseOpenToClient(
  gated: boolean,
  release: Pick<
    ReadinessRelease,
    'status' | 'matchedAt' | 'assignmentStoppedAt'
  >
): boolean {
  if (release.status === 'cancelled') return false;
  if (gated && isStoppedByAssignment(release)) return false;
  return !gated || release.status === 'signed' || !!release.matchedAt;
}

/** Why a waiting release is not open yet (admin wording). */
export type ReadinessGap =
  | 'decision_missing'
  /** The latest decision was already paid out by an earlier release. */
  | 'decision_paid'
  /** Further decision: staff have to say what its amount stands for. */
  | 'award_unclear'
  | 'amount_missing'
  | 'amount_mismatch';

export function readinessGap(
  decision: ReadinessDecision | null,
  release: ReadinessRelease,
  /** All releases of the case. */
  releases: ReadinessRelease[] = []
): ReadinessGap | null {
  if (release.matchedAt) return null;
  if (!decision || !decision.publishedAt) return 'decision_missing';
  if (decision.refundAmountEur === null || decision.refundAmountEur === '')
    return 'amount_missing';
  const award = awardState(decision, releases);
  if (award.kind === 'paid') return 'decision_paid';
  if (award.kind === 'unclear') return 'award_unclear';
  if (!amountsMatch(award.payableEur, release.amountReceivedEur))
    return 'amount_mismatch';
  return null;
}
