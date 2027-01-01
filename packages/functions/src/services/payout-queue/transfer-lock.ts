/**
 * The last check before a transfer is recorded, split or created, inside
 * the transaction that saves it. The release and the claim stay locked, so
 * a hold or a new instruction (payout-flow/bank-change.ts) comes before or
 * after the save, never in between.
 */

import { eq, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutReleaseHolds } from '../../drizzle/schema/payout-holds';
import { db } from '../../utils/db';
import { replacedSent } from '../payout-flow/release-holds';

export interface TransferState {
  signed: boolean;
  /**
   * Hold on the case or on this release, or the money already went out
   * under a replaced instruction.
   */
  held: boolean;
  instructionVersion: number;
  signedAt: Date | null;
  /** What the client signed: where the money goes. */
  route: string | null;
  account: PayoutAccount | null;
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
  return {
    signed: release.status === 'signed',
    held:
      !!release.heldAt ||
      !!release.stoppedAt ||
      !!claim?.heldAt ||
      replaced.size > 0,
    instructionVersion: release.instructionVersion,
    signedAt: release.signedAt,
    route: release.route,
    account: release.account,
  };
}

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
