/**
 * "Mark completed" on a GPR claim: a manager's decision, and not while one
 * of its payouts is open. Completing ends the client updates and cannot be
 * taken back. The other services keep the plain status change.
 */
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { claimsTable, type Claim } from '../drizzle/schema/claims';
import { auditLogs } from '../drizzle/schema/shared';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
  payoutTransferReports,
} from '../drizzle/schema/payout-holds';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { endedState, type EndedState } from './claim-ended';
import { ClaimsApplicationService } from './claims-application';
import { releaseFacts } from './claims-list';
import type { ReleaseFacts } from './claims-list/rule';
import {
  changesKey,
  changesToConfirm,
  type AwardChange,
} from './payout-flow/award-changes';
import {
  missingAwardsOf,
  missingAwardText,
  zeroedAwardsOf,
  zeroedText,
} from './payout-flow/missing-awards';

export class ClaimCompletionError extends Error {
  readonly status = 409;
  constructor(
    message: string,
    readonly code: 'payout_open' | 'not_open' | 'changes_to_confirm',
    /** What the manager has to check, and the key that confirms it. */
    readonly confirm?: { changes: AwardChange[]; key: string }
  ) {
    super(message);
  }
}

/** Somebody completed it a moment before: nothing left to write. */
class AlreadyCompleted extends Error {}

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
    `The claim cannot be completed: ${reason}. Settle it under “Payout” first.`,
    'payout_open'
  );

/**
 * Every published decision has to be paid: by completed payouts, or, as a
 * manager decided, by the old process. The payouts were checked before.
 * What other staff changed so that less is missing, and an award paid with
 * the payout of another one, the manager confirms.
 */
async function refuseMissingMoney(
  tx: any,
  claimId: string,
  actorId: string,
  confirmed?: string
): Promise<void> {
  const [claim]: (typeof claimsTable.$inferSelect)[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [first, ...others] = await missingAwardsOf(claim, tx);
  if (first)
    throw new ClaimCompletionError(
      `The claim cannot be completed: ${missingAwardText(first, others.length)}${zeroedText(await zeroedAwardsOf(claimId, tx))}`,
      'payout_open'
    );
  const changes = await changesToConfirm(claim, tx);
  if (!changes.length) return;
  const key = changesKey(changes);
  if (confirmed !== key)
    throw new ClaimCompletionError(
      `The claim is not completed yet: a manager has to check and confirm ${changes.length === 1 ? 'one point' : `${changes.length} points`} about the money of its refund decisions first.${confirmed ? ' The list has changed since it was shown.' : ''}`,
      'changes_to_confirm',
      { changes, key }
    );
  await tx.insert(auditLogs).values({
    userId: actorId,
    action: 'claim_completion_changes_confirmed',
    resource: 'claim',
    resourceId: claimId,
    details: { changes },
  });
}

/**
 * Inside the transaction; the lock keeps new money and other decisions out
 * until it is saved. What was read before the lock may be old.
 */
async function lockAndCheck(
  tx: any,
  claimId: string,
  actorId: string,
  confirmed?: string
): Promise<void> {
  const [claim] = await tx
    .select({
      status: claimsTable.status,
      ended: sql<EndedState | null>`${endedState}`,
      heldAt: claimsTable.payoutHoldAt,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (claim?.status === 'completed') throw new AlreadyCompleted();
  if (claim?.status !== 'processing' || claim.ended)
    throw new ClaimCompletionError(
      `The claim cannot be completed: it is ${claim?.ended ?? 'not in processing any more'}. Reload the page.`,
      'not_open'
    );
  if (claim.heldAt) throw refuse('its payout is on hold');
  // Also when the new transfer is out: the client may have been paid twice.
  const [report] = await tx
    .select({ id: payoutTransferReports.id })
    .from(payoutTransferReports)
    .where(
      and(
        eq(payoutTransferReports.claimId, claimId),
        isNull(payoutTransferReports.resolvedAt)
      )
    )
    .limit(1);
  if (report)
    throw refuse(
      'the law firm reported a transfer that a manager has to check'
    );
  const releases: (typeof payoutReleases.$inferSelect)[] = await tx
    .select()
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    );
  if (!releases.length)
    return refuseMissingMoney(tx, claimId, actorId, confirmed);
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
  await refuseMissingMoney(tx, claimId, actorId, confirmed);
}

/**
 * GPR only; the caller has checked the right `claims.decide`. A repeated
 * request gets the completed claim and writes nothing.
 */
export async function completeGprClaim(
  claimId: string,
  actorId: string,
  note?: string,
  /** The key of the list of changes the manager checked. */
  confirmed?: string
): Promise<Claim> {
  try {
    return await ClaimsApplicationService.updateClaimStatus(
      claimId,
      'completed',
      actorId,
      note,
      {
        from: ['processing', 'completed'],
        metadata: {},
        before: (tx) => lockAndCheck(tx, claimId, actorId, confirmed),
      }
    );
  } catch (error) {
    if (!(error instanceof AlreadyCompleted)) throw error;
    return (await ClaimsApplicationService.getClaimAsAdmin(claimId))!;
  }
}
