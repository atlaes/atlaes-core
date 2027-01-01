/**
 * A release that waits for a manager to match it (migration 0066). Once
 * the published decision and the waiting funds differed, correcting or
 * replacing the decision must not open the payout by itself (handover v1.2
 * ch. 07): the difference is written to the release and stays until a
 * manager matches it. The audit log only records it.
 */

import { amountsMatch, readinessGap } from './readiness';
import type { ReadinessDecision, ReadinessRelease } from './readiness';
import { awardState } from './additional-award';

export interface HeldRelease {
  matchedAt: Date | null;
  matchHeldAt: Date | null;
  matchHeldReason: string | null;
}

/** How the reason starts when a newer decision ended the match. */
export const NEWER_AMOUNT =
  'A newer decision with another amount was published:';

/** The same when the amount of the matched decision itself was changed. */
export const CORRECTED_AMOUNT =
  'The amount of the matched decision was corrected:';

/**
 * Signed for the older decision, and a newer one with another amount came
 * since (newer-decision.ts): held until a manager matches it again.
 */
export const rematchPending = (
  r: Pick<HeldRelease, 'matchedAt' | 'matchHeldAt'>
): boolean => !!r.matchHeldAt && !!r.matchedAt && r.matchHeldAt > r.matchedAt;

/** Why a manager has to match the payment again, or null. */
export const rematchReason = (r: HeldRelease): string | null =>
  (rematchPending(r) || isMatchHeld(r)) &&
  [NEWER_AMOUNT, CORRECTED_AMOUNT].some((x) => r.matchHeldReason?.startsWith(x))
    ? r.matchHeldReason
    : null;

export const isMatchHeld = (r: HeldRelease): boolean =>
  !!r.matchHeldAt && !r.matchedAt;

/** What staff read once the amounts agree and the hold is all that is left. */
export const matchHeldNote = (r: HeldRelease): string =>
  `${r.matchHeldReason ?? 'The decision and the funds differed before.'} The decision was corrected or replaced since. A manager has to match it to the funds, with a reason, before the client is invited.`;

const euro = (v: string | number | null) => `€${Number(v).toFixed(2)}`;

/**
 * Waiting releases the published decision differs from, with the reason.
 * None while the decision still agrees with one of them or belongs to
 * another payout: then it says nothing about the others. A decision
 * without an amount states no difference.
 *
 * A further award is only as good as the prior award entered for it, so a
 * prior award other than what was paid out so far (`expectedPriorEur`) is a
 * difference too, whenever the funds arrived, unless a manager entered it.
 */
export function differingReleases<R extends ReadinessRelease>(
  decision: ReadinessDecision | null,
  releases: R[],
  expectedPriorEur: number | null = null
): { release: R; reason: string }[] {
  if (!decision?.publishedAt) return [];
  const live = releases.filter((r) => r.status !== 'cancelled');
  if (live.some((r) => r.decisionId === decision.id && r.matchedAt)) return [];
  const waiting = live.filter((r) => r.status === 'open' && !r.matchedAt);
  const award = awardState(decision, live);
  const prior = Number(decision.priorAwardEur);
  if (
    award.kind === 'additional' &&
    !decision.awardApprovedBy &&
    expectedPriorEur !== null &&
    !amountsMatch(prior, expectedPriorEur)
  )
    return waiting.map((release) => ({
      release,
      reason: `The earlier award was entered as ${euro(prior)}, but ${euro(expectedPriorEur)} is on file.`,
    }));
  if (
    waiting.some(
      (r) => readinessGap(decision, r, releases) !== 'amount_mismatch'
    )
  )
    return [];
  return waiting.map((release) => ({
    release,
    reason: `The decision said ${euro(award.payableEur)}, but ${euro(release.amountReceivedEur)} arrived.`,
  }));
}
