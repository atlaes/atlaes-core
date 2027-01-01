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
 * It goes on only when a manager matches it again, with a reason. GPR only.
 * It runs in the transaction that publishes the decision, so nothing is done
 * about cases from before.
 */
import { and, asc, eq } from 'drizzle-orm';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { resolveCaseType, type claimsTable } from '../../drizzle/schema/claims';
import { wasInstructed } from './additional-award';
import { todayBerlin } from './deadlines';
import { NEWER_AMOUNT } from './match-hold';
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
  // A manager who recorded it as a further award has looked at both.
  if (!d?.publishedAt || d.awardApprovedBy) return [];
  // Locked: a signature comes before or after.
  const releases: ReleaseRow[] = await tx
    .select()
    .from(payoutReleases)
    .where(eq(payoutReleases.claimId, claim.id))
    .orderBy(asc(payoutReleases.createdAt))
    .for('update');
  const now = payableCents(d);
  const held: HeldPayout[] = [];
  for (const r of releases) {
    if (r.status === 'cancelled' || !r.matchedAt || r.decisionId === d.id)
      continue;
    const old = decisions.find((x) => x.id === r.decisionId) ?? null;
    if (old ? !isNewer(d, old) : !(d.createdAt! > r.matchedAt)) continue;
    const then = old
      ? payableCents(old)
      : Math.round(Number(r.amountReceivedEur) * 100);
    if (now !== null && now === then) continue;
    if (
      before?.publishedAt &&
      payableCents(before) === now &&
      (!old || isNewer(before, old))
    )
      continue;
    const lines = await tx
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, r.id))
      .for('update');
    const stage = executionStage(r, lines);
    if (stage === 'sent') continue;
    const reason = `${NEWER_AMOUNT} ${euro(now)} instead of ${euro(then)}. ${stepText(r, stage)}`;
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
          : { matchedAt: null, matchedBy: null, decisionId: null }),
        updatedAt: at,
      })
      .where(
        and(eq(payoutReleases.id, r.id), eq(payoutReleases.claimId, claim.id))
      );
    held.push({ releaseId: r.id, formerDecisionId: r.decisionId, reason });
  }
  return held;
}
