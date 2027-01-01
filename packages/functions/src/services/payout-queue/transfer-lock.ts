/**
 * The last check before a transfer is recorded, split or created, inside
 * the transaction that saves it. The release and the claim stay locked, so
 * a hold or a new instruction (payout-flow/bank-change.ts) comes before or
 * after the save, never in between.
 *
 * THE ORDER OF THE LOCKS, for everything that touches a payout:
 *
 *   1. the release (several of one claim: by id)
 *   2. the claim
 *   3. its transfers, holds, decisions, statement lines and lists
 *
 * Who takes the claim first and then needs a release can wait for a
 * transfer that waits for the claim, and the database ends one of the two
 * with an error. `lockForTransfer`, `lockRelease` (bank-change.ts) and
 * `lockClaimWithReleases` (below) keep to it.
 */

import { asc, eq, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutReleaseHolds } from '../../drizzle/schema/payout-holds';
import { db } from '../../utils/db';
import { withdrawalStops } from '../payout-emails/ended-claim';
import {
  openTransferReports,
  replacedSent,
} from '../payout-flow/release-holds';

export interface TransferState {
  signed: boolean;
  /**
   * Hold on the case or on this release, the money already went out under
   * a replaced instruction, or the firm's report that a stopped transfer
   * was sent is not answered.
   */
  held: boolean;
  /**
   * The client withdrew from the contract and nobody has settled it or
   * decided that this payout goes on. Nothing may be sent, as for a hold;
   * apart from `held` because staff read another reason.
   */
  withdrawn: boolean;
  instructionVersion: number;
  signedAt: Date | null;
  /** What the client signed: where the money goes. */
  route: string | null;
  account: PayoutAccount | null;
}

/** The claim for a change, its releases before it. */
export async function lockClaimWithReleases(
  tx: Pick<typeof db, 'select'>,
  claimId: string
): Promise<void> {
  await tx
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(eq(payoutReleases.claimId, claimId))
    .orderBy(asc(payoutReleases.id))
    .for('update');
  await tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
}

export async function lockForTransfer(
  tx: Pick<typeof db, 'select'>,
  releaseId: string
): Promise<TransferState> {
  const [release] = await tx
    .select({
      claimId: payoutReleases.claimId,
      status: payoutReleases.status,
      heldAt: payoutReleases.heldAt,
      stoppedAt: payoutReleases.assignmentStoppedAt,
      instructionVersion: payoutReleases.instructionVersion,
      signedAt: payoutReleases.signedAt,
      route: payoutReleases.route,
      account: payoutReleases.account,
    })
    .from(payoutReleases)
    .where(eq(payoutReleases.id, releaseId))
    .for('share');
  if (!release)
    return {
      signed: false,
      held: false,
      withdrawn: false,
      instructionVersion: 0,
      signedAt: null,
      route: null,
      account: null,
    };
  const [claim] = await tx
    .select({ heldAt: claimsTable.payoutHoldAt })
    .from(claimsTable)
    .where(eq(claimsTable.id, release.claimId))
    .for('share');
  const replaced = await replacedSent([releaseId], tx);
  const reports = await openTransferReports([releaseId], tx);
  // A withdrawal is saved together with the claim, which is locked above.
  const withdrawn = await withdrawalStops(release.claimId, releaseId, tx);
  return {
    signed: release.status === 'signed',
    held:
      !!release.heldAt ||
      !!release.stoppedAt ||
      !!claim?.heldAt ||
      replaced.size > 0 ||
      reports.length > 0,
    withdrawn,
    instructionVersion: release.instructionVersion,
    signedAt: release.signedAt,
    route: release.route,
    account: release.account,
  };
}

/** Nothing of this payout may be sent or recorded as sent. */
export const isTransferStopped = (
  s: Pick<TransferState, 'held' | 'withdrawn'>
): boolean => s.held || s.withdrawn;

/** The line belonged to an instruction that has been replaced since. */
export async function lineWasReplaced(lineId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: payoutReleaseHolds.id })
    .from(payoutReleaseHolds)
    .where(
      sql`${payoutReleaseHolds.removedLines} @> ${JSON.stringify([{ id: lineId }])}::jsonb`
    )
    .limit(1);
  return !!row;
}
