/**
 * "Mark completed" on a GPR claim: a manager's decision, and not while one
 * of its payouts is open. Completing ends the client updates and cannot be
 * taken back. The other services keep the plain status change.
 */
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { claimsTable, type Claim } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../drizzle/schema/payout-holds';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { ClaimsApplicationService } from './claims-application';
import { releaseFacts } from './claims-list';
import type { ReleaseFacts } from './claims-list/rule';

export class ClaimCompletionError extends Error {
  readonly status = 409;
  readonly code = 'payout_open';
}

/** Why this payout keeps the claim open, or null: paid and no question. */
export function openPayoutReason(r: ReleaseFacts): string | null {
  if (r.returned) return 'a payment came back and is not settled';
  if (r.held) return 'a payout is on hold';
  if (r.transfer === 'not_received')
    return 'the client reported that a payment did not arrive';
  return r.transfer === 'sent' || r.transfer === 'done'
    ? null
    : 'a payout is not fully paid yet';
}

const refuse = (reason: string) =>
  new ClaimCompletionError(
    `The claim cannot be completed: ${reason}. Settle it under “Payout” first.`
  );

/** Inside the transaction; the lock keeps new money out until it is saved. */
async function refuseOpenPayout(tx: any, claimId: string): Promise<void> {
  const [claim] = await tx
    .select({ heldAt: claimsTable.payoutHoldAt })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (claim?.heldAt) throw refuse('its payout is on hold');
  const releases: (typeof payoutReleases.$inferSelect)[] = await tx
    .select()
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    );
  if (!releases.length) return;
  const ids = releases.map((r) => r.id);
  const lines: (typeof payoutLines.$inferSelect)[] = await tx
    .select()
    .from(payoutLines)
    .where(
      and(
        inArray(payoutLines.payoutReleaseId, ids),
        eq(payoutLines.kind, 'client')
      )
    );
  const holds: (typeof payoutReleaseHolds.$inferSelect)[] = await tx
    .select()
    .from(payoutReleaseHolds)
    .where(
      and(
        inArray(payoutReleaseHolds.releaseId, ids),
        isNull(payoutReleaseHolds.liftedAt)
      )
    );
  const returns: { releaseId: string }[] = await tx
    .select({ releaseId: payoutReturns.releaseId })
    .from(payoutReturns)
    .where(
      and(inArray(payoutReturns.releaseId, ids), isNull(payoutReturns.closedAt))
    );
  const rest = {
    lines: new Map(
      ids.map((id) => [id, lines.filter((l) => l.payoutReleaseId === id)])
    ),
    releaseHolds: new Map(
      ids.map((id) => [id, holds.filter((h) => h.releaseId === id)])
    ),
    returned: new Set(returns.map((r) => r.releaseId)),
  };
  for (const r of releases) {
    const reason = openPayoutReason(releaseFacts(r, rest));
    if (reason) throw refuse(reason);
  }
}

/** GPR only; the caller has checked the right `claims.decide`. */
export const completeGprClaim = (
  claimId: string,
  actorId: string,
  note?: string
): Promise<Claim> =>
  ClaimsApplicationService.updateClaimStatus(
    claimId,
    'completed',
    actorId,
    note,
    {
      from: ['processing'],
      metadata: {},
      before: (tx) => refuseOpenPayout(tx, claimId),
    }
  );
