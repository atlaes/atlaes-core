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

export interface ReadinessClaim extends RouteRow {
  caseType: string | null;
}

export interface ReadinessDecision {
  id: string;
  refundAmountEur: string | number | null;
  publishedAt: Date | null;
}

export interface ReadinessRelease {
  id: string;
  status: string;
  amountReceivedEur: string | number;
  decisionId: string | null;
  matchedAt: Date | null;
}

/**
 * GPR escrow payouts wait for the match. Not gated: bAV, and the direct
 * route (the DRV pays the client, so there are no escrow funds to match;
 * the decision alone opens its review).
 */
export function readinessGated(claim: ReadinessClaim): boolean {
  return claim.caseType !== 'bav_cashout' && !isDirectDrvRefund(claim);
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
 * different amount.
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
  return amountsMatch(decision.refundAmountEur, r.amountReceivedEur) ? r : null;
}

/** The client may see and act on this release. */
export function releaseOpenToClient(
  gated: boolean,
  release: Pick<ReadinessRelease, 'status' | 'matchedAt'>
): boolean {
  if (release.status === 'cancelled') return false;
  return !gated || release.status === 'signed' || !!release.matchedAt;
}

/** Why a waiting release is not open yet (admin wording). */
export function readinessGap(
  decision: ReadinessDecision | null,
  release: ReadinessRelease
): 'decision_missing' | 'amount_missing' | 'amount_mismatch' | null {
  if (release.matchedAt) return null;
  if (!decision || !decision.publishedAt) return 'decision_missing';
  if (decision.refundAmountEur === null || decision.refundAmountEur === '')
    return 'amount_missing';
  if (!amountsMatch(decision.refundAmountEur, release.amountReceivedEur))
    return 'amount_mismatch';
  return null;
}
