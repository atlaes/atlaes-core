/**
 * A release that waits for a manager to match it (migration 0066). Once
 * the published decision and the waiting funds differed, correcting or
 * replacing the decision must not open the payout by itself (handover v1.2
 * ch. 07): the difference is written to the release and stays until a
 * manager matches it. The audit log only records it.
 */

import { readinessGap } from './readiness';
import type { ReadinessDecision, ReadinessRelease } from './readiness';
import { awardState } from './additional-award';

export interface HeldRelease {
  matchedAt: Date | null;
  matchHeldAt: Date | null;
  matchHeldReason: string | null;
}

export const isMatchHeld = (r: HeldRelease): boolean =>
  !!r.matchHeldAt && !r.matchedAt;

/** What staff read once the amounts agree and the hold is all that is left. */
export const matchHeldNote = (r: HeldRelease): string =>
  `${r.matchHeldReason ?? 'The decision and the funds differed before.'} The decision was corrected or replaced since. A manager has to match it to the funds before the client is invited.`;

const euro = (v: string | number | null) => `€${Number(v).toFixed(2)}`;

/**
 * Waiting releases the published decision differs from, with the reason.
 * None while the decision still agrees with one of them or belongs to
 * another payout: then it says nothing about the others. A decision
 * without an amount states no difference.
 */
export function differingReleases<R extends ReadinessRelease>(
  decision: ReadinessDecision | null,
  releases: R[]
): { release: R; reason: string }[] {
  if (!decision?.publishedAt) return [];
  const live = releases.filter((r) => r.status !== 'cancelled');
  if (live.some((r) => r.decisionId === decision.id && r.matchedAt)) return [];
  const waiting = live.filter((r) => r.status === 'open' && !r.matchedAt);
  if (
    waiting.some(
      (r) => readinessGap(decision, r, releases) !== 'amount_mismatch'
    )
  )
    return [];
  const { payableEur } = awardState(decision, live);
  return waiting.map((release) => ({
    release,
    reason: `The decision said ${euro(payableEur)}, but ${euro(release.amountReceivedEur)} arrived.`,
  }));
}
