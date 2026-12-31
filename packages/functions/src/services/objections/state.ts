/**
 * What an objection allows right now. Reads only, and no imports of the
 * services that ask (drv-rejections/messages.ts).
 */

import { and, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  drvObjections,
  type DrvObjectionRow,
} from '../../drizzle/schema/drv-objections';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import { whenTableExists } from '../../utils/missing-table';

export async function objectionOf(
  rejectionId: string,
  exec: any = db
): Promise<DrvObjectionRow | null> {
  const [row] = await whenTableExists<DrvObjectionRow[]>(
    () =>
      exec
        .select()
        .from(drvObjections)
        .where(eq(drvObjections.rejectionId, rejectionId))
        .limit(1),
    []
  );
  return row ?? null;
}

/** Filed, and the rejection still says so. */
export const isPending = (
  o: DrvObjectionRow | null,
  r: Pick<DrvRejectionRow, 'state' | 'disposition'>
): boolean =>
  o?.state === 'pending' &&
  r.state === 'recorded' &&
  r.disposition === 'objection_submitted';

/** A letter of the claim nobody has dealt with; the proof is no news. */
async function openLetter(r: DrvRejectionRow, exec: any): Promise<boolean> {
  const [row] = await exec
    .select({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .where(
      and(
        or(
          eq(lawFirmLetters.claimId, r.claimId!),
          and(
            isNull(lawFirmLetters.claimId),
            eq(lawFirmLetters.knownClaimId, r.claimId!)
          )
        ),
        ne(lawFirmLetters.channel, 'client_decision'),
        or(
          eq(lawFirmLetters.status, 'needs_review'),
          eq(lawFirmLetters.nextStepStatus, 'pending')
        ),
        r.letterId ? ne(lawFirmLetters.id, r.letterId) : undefined,
        r.objectionEvidenceId
          ? sql`${lawFirmLetters.documentId} is distinct from ${r.objectionEvidenceId}`
          : undefined
      )
    )
    .limit(1);
  return !!row;
}

/** A rejection or refund decision that came after the objection was filed. */
export async function laterDecision(
  r: DrvRejectionRow,
  exec: any = db
): Promise<boolean> {
  if (!r.claimId || !r.dispositionAt) return false;
  const [rejection] = await exec
    .select({ id: drvRejections.id })
    .from(drvRejections)
    .where(
      and(
        eq(drvRejections.claimId, r.claimId),
        ne(drvRejections.id, r.id),
        eq(drvRejections.state, 'recorded'),
        gt(drvRejections.recordedAt, r.dispositionAt)
      )
    )
    .limit(1);
  if (rejection) return true;
  const [decision] = await exec
    .select({ id: payoutDecisions.id })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, r.claimId),
        ne(payoutDecisions.source, UPLOAD_REJECTED),
        gt(payoutDecisions.createdAt, r.dispositionAt)
      )
    )
    .limit(1);
  return !!decision;
}

/** Why "still pending, no decision yet" (W2) may not be said; null: it may. */
export async function staleReason(
  r: DrvRejectionRow,
  exec: any = db
): Promise<string | null> {
  if (await laterDecision(r, exec))
    return 'A new decision is on this claim: record the outcome of the objection instead';
  return (await openLetter(r, exec))
    ? 'A letter on this claim has not been dealt with: read it first, then check whether this update is still true'
    : null;
}

/** The same for a message that is about to be sent, W1 included. */
export async function objectionProblem(
  r: DrvRejectionRow,
  kind: string
): Promise<string | null> {
  if (kind !== 'objection_submitted' && kind !== 'objection_pending')
    return null;
  if ((await objectionOf(r.id))?.state === 'resolved')
    return 'The outcome of the objection is recorded, so this text is no longer true';
  return kind === 'objection_pending' ? staleReason(r) : null;
}
