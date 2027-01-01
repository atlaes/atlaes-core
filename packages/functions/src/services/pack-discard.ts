/**
 * The one place where a pack the law firm could fetch is discarded because
 * something in it changed. If the firm has downloaded a pack of a GPR case,
 * the case is held first, so that the old copy is not posted: the portal
 * shows the stop, staff ask the firm, and the case needs a new approval
 * (correction-holds.ts). Otherwise the next download builds it again. A pack
 * that was posted, or that the firm has of an ended case, stays on file.
 *
 * Every caller is listed in routes/firm-pack-replaced.db.test.ts.
 */

import { eq, sql } from 'drizzle-orm';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { endedState, type EndedState } from './claim-ended';
import { firmHasCopies } from './correction-hold-state';
import { isPosted } from './document-signing/pack-current';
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

/** `claim` is as it was before. */
type TakenPack = { kind: 'held' | 'reset'; claim: ClaimRow };
/**
 * `none`: there was no pack to discard. `kept`: what was posted stays on
 * file, and so does the pack the firm has of an ended case: it may have
 * posted it and records the date later.
 */
export type DiscardedPack =
  | TakenPack
  | { kind: 'none' }
  | { kind: 'kept'; why: 'posted' | 'ended' };

/** The firm has no current pack any more. */
export const packTaken = (pack: DiscardedPack): pack is TakenPack =>
  pack.kind === 'held' || pack.kind === 'reset';

/** Why staff have to know that the firm still has the pack as it was. */
export const keptBecause = (
  pack: DiscardedPack
): { kept?: 'posted' | 'ended' } =>
  pack.kind === 'kept' ? { kept: pack.why } : {};

async function whyKept(
  tx: any,
  claim: ClaimRow
): Promise<'posted' | 'ended' | null> {
  if (await isPosted(claim, tx)) return 'posted';
  const [row]: { ended: EndedState | null }[] = await tx
    .select({ ended: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claim.id));
  return row?.ended && (await firmHasCopies(claim.id, tx)) ? 'ended' : null;
}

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
  // First, also after a withdrawal: recorded as not effective later, the
  // case goes on, and the firm must not post the old pack then.
  if (await CorrectionHoldsService.holdForNewPack(tx, claimId, reason, actorId))
    return { kind: 'held', claim };
  if (!claim.submissionPackS3Key) return { kind: 'none' };
  const why = await whyKept(tx, claim);
  if (why) return { kind: 'kept', why };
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
  if (!packTaken(pack)) return;
  const { claim, kind } = pack;
  if (!claim.lawFirmReleasedAt || !claim.lawFirmId) return;
  const { LawFirmService } = await import('./law-firm');
  await LawFirmService.notifyOpsOfCaseUpdate(
    claim,
    kind === 'held' ? 'stopped' : 'pack_updated'
  );
}
