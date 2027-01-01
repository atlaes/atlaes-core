/**
 * A newer decision with another amount is published while a payout is still
 * matched to the older one. The payout must not go on with the old amount:
 *
 *  - not signed yet: it loses its match and waits for a manager, like every
 *    other payout whose amounts differ (match-hold.ts): no invitation, no
 *    reminder, no signature;
 *  - signed (also when it is open again for a new account): the match stays,
 *    because the client signed for it, but the release is held. What has
 *    already been sent is never touched.
 *
 * Changing the payable amount of the matched decision itself does the same.
 *
 * It goes on only when a manager matches it again, with a reason. GPR only.
 * It runs in the transaction that publishes the decision, so nothing is done
 * about cases from before.
 */
import { and, asc, eq } from 'drizzle-orm';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { resolveCaseType, type claimsTable } from '../../drizzle/schema/claims';
import { wasInstructed } from './additional-award';
import { latestFirst } from './decision-order';
import { todayBerlin } from './deadlines';
import { CORRECTED_AMOUNT, NEWER_AMOUNT } from './match-hold';
import { readinessGated } from './readiness';
import { executionStage, type ExecutionStage } from './release-holds';
import { payableCents } from '../partial-payment';

type DecisionRow = typeof payoutDecisions.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

/** Recorded later, or dated later. */
const isNewer = (
  d: Pick<DecisionRow, 'createdAt' | 'decisionDate'>,
  than: Pick<DecisionRow, 'createdAt' | 'decisionDate'>
): boolean =>
  (d.createdAt && than.createdAt ? d.createdAt > than.createdAt : false) ||
  (!!d.decisionDate &&
    !!than.decisionDate &&
    d.decisionDate > than.decisionDate);

const euro = (c: number | null) =>
  c === null ? 'no amount on file' : `EUR ${(c / 100).toFixed(2)}`;

const SENT_TEXT: Record<Exclude<ExecutionStage, 'sent'>, string> = {
  nothing_sent: 'The client has signed; the transfer is on hold.',
  part_sent:
    'The client has signed and part of the money was already sent; the rest is on hold.',
  funded:
    'The client has signed and the money is already with the exchange provider. Tell the provider to wait; the platform cannot stop it there.',
};

function stepText(r: ReleaseRow, stage: ExecutionStage): string {
  if (stage !== 'sent' && wasInstructed(r)) return SENT_TEXT[stage];
  return r.invitedAt
    ? `The client was already invited on ${todayBerlin(r.invitedAt)} and cannot sign now.`
    : 'The client was not invited yet.';
}

/** Why it is held: starts as `rematchReason` expects. */
export const newerReason = (
  prefix: string,
  now: number | null,
  then: number | null,
  r: ReleaseRow,
  stage: ExecutionStage
): string =>
  `${prefix} ${euro(now)} instead of ${euro(then)}. ${stepText(r, stage)}`;

/** What contradicts the payout of `d` after `d` itself was corrected. */
function ownCorrection(
  d: DecisionRow,
  before: DecisionRow | null,
  r: ReleaseRow,
  decisions: DecisionRow[]
): { prefix: string; now: number | null; then: number | null } | null {
  if (!before?.publishedAt) return null;
  const now = payableCents(d);
  const then = payableCents(before);
  // The missing amount was filled in, and it is what arrived.
  const filledIn =
    then === null && now === Math.round(Number(r.amountReceivedEur) * 100);
  if (now !== then)
    return filledIn ? null : { prefix: CORRECTED_AMOUNT, now, then };
  // Its date was corrected, and now another one is the newer one.
  const newer = decisions.find(
    (x) =>
      x.id !== d.id &&
      x.publishedAt &&
      !x.awardApprovedBy &&
      payableCents(x) !== now &&
      latestFirst([x, d])[0] === x &&
      latestFirst([x, before])[0] === before
  );
  return newer
    ? { prefix: NEWER_AMOUNT, now: payableCents(newer), then: now }
    : null;
}

export interface HeldPayout {
  releaseId: string;
  formerDecisionId: string | null;
  reason: string;
}

/**
 * Holds every payout that the newly published decision contradicts. The
 * caller locks the claim and saved the decision in the same transaction.
 */
export async function holdForNewerDecision(
  tx: any,
  claim: typeof claimsTable.$inferSelect,
  decisionId: string,
  actorId: string | null,
  /** The decision before a correction: what it contradicted already. */
  before: DecisionRow | null = null
): Promise<HeldPayout[]> {
  if (resolveCaseType(claim) !== 'drv_refund' || !readinessGated(claim))
    return [];
  const decisions: DecisionRow[] = await tx
    .select()
    .from(payoutDecisions)
    .where(eq(payoutDecisions.claimId, claim.id));
  const d = decisions.find((x) => x.id === decisionId);
  if (!d?.publishedAt) return [];
  // Locked: a signature comes before or after.
  const releases: ReleaseRow[] = await tx
    .select()
    .from(payoutReleases)
    .where(eq(payoutReleases.claimId, claim.id))
    .orderBy(asc(payoutReleases.createdAt))
    .for('update');
  const now = payableCents(d);
  const held: HeldPayout[] = [];
  /** Another decision than the one the payout is matched to. */
  const byNewer = (r: ReleaseRow) => {
    // A manager who recorded it as a further award has looked at both.
    if (d.awardApprovedBy) return null;
    const old = decisions.find((x) => x.id === r.decisionId) ?? null;
    if (old ? !isNewer(d, old) : !(d.createdAt! > r.matchedAt!)) return null;
    const then = old
      ? payableCents(old)
      : Math.round(Number(r.amountReceivedEur) * 100);
    if (now !== null && now === then) return null;
    if (
      before?.publishedAt &&
      payableCents(before) === now &&
      (!old || isNewer(before, old))
    )
      return null;
    return { prefix: NEWER_AMOUNT, now, then };
  };
  for (const r of releases) {
    if (r.status === 'cancelled' || !r.matchedAt) continue;
    const found =
      r.decisionId === d.id
        ? ownCorrection(d, before, r, decisions)
        : byNewer(r);
    if (!found) continue;
    const lines = await tx
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, r.id))
      .for('update');
    const stage = executionStage(r, lines);
    if (stage === 'sent') continue;
    const reason = newerReason(found.prefix, found.now, found.then, r, stage);
    // Always after the match it revokes.
    const at = new Date(Math.max(Date.now(), r.matchedAt.getTime() + 1));
    await tx
      .update(payoutReleases)
      .set({
        matchHeldAt: at,
        matchHeldBy: actorId,
        matchHeldReason: reason,
        ...(wasInstructed(r)
          ? { heldAt: r.heldAt ?? at }
          : // The decision stays on the row: a manager can keep it.
            { matchedAt: null, matchedBy: null }),
        updatedAt: at,
      })
      .where(
        and(eq(payoutReleases.id, r.id), eq(payoutReleases.claimId, claim.id))
      );
    held.push({ releaseId: r.id, formerDecisionId: r.decisionId, reason });
  }
  return held;
}
