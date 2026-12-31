/**
 * The task "Get new signatures after the correction": at most one open task
 * per claim, and only while a paper is missing. Called wherever that can
 * change: a correction, a confirmed paper, the firm's answer, a posting, a
 * change of route, a release. Whoever saves a new online signature has to
 * call it too.
 */

import { and, eq, like } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { openCorrectionHold } from './correction-hold-state';
import { addFirmTask } from './firm-task';
import { paperLabel } from './identity-correction-rules';
import { papersMissing } from './identity-correction-state';
import { closeForSource } from './staff-tasks/store';

export const DIRECT_FORMS_HELP =
  'The client cannot sign online again after the submission yet, so the direct pack stays blocked. Today: ask the client to sign the corrected forms on paper and upload the scan to this claim. It is kept as proof, but the direct pack cannot use it. If the case goes to the law firm instead, confirm the scans under “Correct client details”.';

export const signatureTaskPrefix = (claimId: string) =>
  `identity_signatures:${claimId}:`;
export const SIGNATURES_IN = 'The new signatures are in';

export async function syncSignatureTask(
  tx: any,
  claimId: string,
  actorId: string | null
): Promise<void> {
  const prefix = signatureTaskPrefix(claimId);
  const [claim] = await tx
    .select({
      firmPostedAt: claimsTable.lawFirmSubmittedAt,
      dispatchedAt: claimsTable.submissionDispatchedAt,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const posted =
    !!(claim?.firmPostedAt || claim?.dispatchedAt) ||
    (await openCorrectionHold(claimId, tx))?.firmAnswer === 'posted';
  const missing = posted
    ? []
    : (await papersMissing(claimId, tx)).map(([key]) => key);
  const open: { id: string; key: string; detail: string | null }[] = await tx
    .select({
      id: staffTasks.id,
      key: staffTasks.dedupeKey,
      detail: staffTasks.detail,
    })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${prefix}%`)
      )
    );
  if (!missing.length) {
    await closeForSource(
      tx,
      { dedupeKeys: open.map((t) => t.key) },
      {
        actorId,
        reason: posted
          ? 'The application was posted; no new signature is asked for'
          : SIGNATURES_IN,
      }
    );
    return;
  }
  const detail = `Signed with the old details: ${missing.map(paperLabel).join(', ')}. ${
    missing.includes('direct_forms')
      ? DIRECT_FORMS_HELP
      : 'The claim is not released, and its pack is neither handed out nor posted, until the new papers are on file and confirmed under “Correct client details”.'
  }`;
  if (!open.length)
    await addFirmTask(tx, {
      claimId,
      title: 'Get new signatures after the correction',
      detail,
      key: `${prefix}${Date.now()}`,
      actorId,
      rule: 'identity_corrected',
    });
  else if (open[0].detail !== detail)
    await tx
      .update(staffTasks)
      .set({ detail, updatedAt: new Date() })
      .where(eq(staffTasks.id, open[0].id));
}
