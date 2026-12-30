/**
 * Reads of the correction hold (services/correction-holds.ts) for the law
 * firm's portal and the release gate. Kept apart: those import nothing of
 * the service.
 */

import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import {
  correctionHolds,
  type CorrectionHoldRow,
} from '../drizzle/schema/correction-holds';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';

/**
 * The open hold of a claim. In a savepoint when it runs in a transaction:
 * between a deploy and its migration the table is missing.
 */
export function openCorrectionHold(
  claimId: string,
  exec: any = db
): Promise<CorrectionHoldRow | null> {
  return whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const [row] = await tx
          .select()
          .from(correctionHolds)
          .where(
            and(
              eq(correctionHolds.claimId, claimId),
              isNull(correctionHolds.endedAt)
            )
          )
          .limit(1);
        return row ?? null;
      }),
    null
  );
}

/**
 * May the firm record a posting? During a hold only after it told ATLAES
 * that it posted the pack; also from a page that was open before the hold.
 */
export function refusePostingDuringHold(hold: CorrectionHoldRow | null): void {
  if (!hold || hold.firmAnswer === 'posted') return;
  throw new Error(
    'Invalid event: ATLAES has put this case on hold, so the submission cannot be recorded; please contact ATLAES'
  );
}

/** The routes in front of a claim stay as they are while it is held. */
export async function refuseRouteChangeDuringHold(
  tx: any,
  claimId: string
): Promise<void> {
  if (await openCorrectionHold(claimId, tx))
    throw new Error(
      'Invalid routing change: the claim is on hold for a correction; end that hold first'
    );
}

/**
 * The hold was ended, the firm had a pack before it and has not fetched a
 * new one since: it has to compare the data and download again.
 */
export async function mustDownloadAgain(claimId: string): Promise<boolean> {
  return whenTableExists(async () => {
    const [last] = await db
      .select()
      .from(correctionHolds)
      .where(eq(correctionHolds.claimId, claimId))
      .orderBy(desc(correctionHolds.openedAt))
      .limit(1);
    if (last?.endKind !== 'resumed' || !last.downloadedVersion) return false;
    const [fresh] = await db
      .select({ id: submissionPackVersions.id })
      .from(submissionPackVersions)
      .where(
        and(
          eq(submissionPackVersions.claimId, claimId),
          gt(submissionPackVersions.firstDownloadedAt, last.endedAt!)
        )
      )
      .limit(1);
    return !fresh;
  }, false);
}
