/**
 * The setting "survivor packs" was switched: the open surviving-spouse
 * claims get the staff tasks that fit it now. Switched off, a request to
 * sign is taken back and staff are told about a pack the firm has. Nobody
 * is written to, no date or release changes.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { syncSignatureTask } from './identity-signature-task';

export async function survivorPacksSwitched(
  actorId: string | null
): Promise<void> {
  const claims = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.claimType, 'surviving_spouse'),
        inArray(claimsTable.status, ['submitted', 'processing']),
        isNull(claimsTable.lawFirmSubmittedAt)
      )
    );
  for (const claim of claims) {
    if (resolveCaseType(claim) !== 'drv_refund') continue;
    try {
      await db.transaction(async (tx: any) => {
        await tx
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(eq(claimsTable.id, claim.id))
          .for('update');
        await syncSignatureTask(tx, claim.id, actorId);
      });
    } catch (error) {
      // The setting is saved; the gates ask it themselves.
      logger.error('Survivor claim not updated after the setting changed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
  }
}
