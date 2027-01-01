/**
 * The one place where a pack the law firm could fetch is discarded because
 * something in it changed. If the firm has downloaded a pack of a GPR case,
 * the case is held first, so that the old copy is not posted: the portal
 * shows the stop, staff ask the firm, and the case needs a new approval
 * (correction-holds.ts). Otherwise the next download builds it again.
 *
 * Every caller is listed in routes/firm-pack-replaced.db.test.ts.
 */

import { eq } from 'drizzle-orm';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { PackVersionsService } from './pack-versions';

type ClaimRow = typeof claimsTable.$inferSelect;

/** Clears the frozen pack: the next firm download builds it again. */
export const PACK_RESET_FIELDS = {
  submissionPackS3Key: null,
  submissionPackGeneratedAt: null,
  submissionPackManifest: null,
  lawFirmDownloadedAt: null,
  lawFirmCaseState: 'new',
  lawFirmOverdueWarnedAt: null,
} as const;

/** The claim as it was before. `none`: there was no pack to discard. */
export type DiscardedPack =
  | { kind: 'held' | 'reset'; claim: ClaimRow }
  | { kind: 'none' };

/**
 * In the transaction of the change itself, before it: the claim is locked,
 * so a pack being built sees the change, or the change sees the pack.
 * Refused once the firm saved its posting date. Pass the result to
 * `tellOpsOfDiscard` after the commit.
 */
export async function discardPack(
  tx: any,
  claimId: string,
  reason: string,
  actorId: string | null
): Promise<DiscardedPack> {
  // Loaded on use: both import files that use this one.
  const { CorrectionHoldsService } = await import('./correction-holds');
  const [claim]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (!claim) throw new Error('Claim not found');
  if (claim.lawFirmSubmittedAt)
    throw new Error(
      'Invalid change: the firm already sent this case to the provider'
    );
  if (await CorrectionHoldsService.holdForNewPack(tx, claimId, reason, actorId))
    return { kind: 'held', claim };
  if (!claim.submissionPackS3Key) return { kind: 'none' };
  await PackVersionsService.lockCurrent(tx, claimId);
  await tx
    .update(claimsTable)
    .set({ ...PACK_RESET_FIELDS, updatedAt: new Date() })
    .where(eq(claimsTable.id, claimId));
  await PackVersionsService.supersede(tx, claimId, {
    reason: 'pack_reset',
    note: reason,
    actorId,
  });
  await tx.insert(auditLogs).values({
    userId: actorId,
    action: 'law_firm_pack_reset',
    resource: 'claim',
    resourceId: claimId,
    details: { firmId: claim.lawFirmId, reason },
  });
  return { kind: 'reset', claim };
}

/** Internal e-mail, never to the firm; never throws. After the commit. */
export async function tellOpsOfDiscard(pack: DiscardedPack): Promise<void> {
  if (pack.kind === 'none') return;
  const { claim, kind } = pack;
  if (!claim.lawFirmReleasedAt || !claim.lawFirmId) return;
  const { LawFirmService } = await import('./law-firm');
  await LawFirmService.notifyOpsOfCaseUpdate(
    claim,
    kind === 'held' ? 'stopped' : 'pack_updated'
  );
}
