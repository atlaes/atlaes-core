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
import { withdrawOutdated } from './document-signing/outdated';
import { addFirmTask } from './firm-task';
import { paperLabel } from './identity-correction-rules';
import { papersToRenew } from './identity-correction-state';
import { todayBerlin } from './payout-flow/deadlines';
import { closeForSource } from './staff-tasks/store';

export const DIRECT_FORMS_HELP =
  'The direct pack cannot use a scan. Ask the client to sign the changed forms in the account, under “Sign again”. Until then the direct pack stays blocked.';

export async function syncSignatureTask(
  tx: any,
  claimId: string,
  actorId: string | null
): Promise<void> {
  const prefix = `identity_signatures:${claimId}:`;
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
    : [...(await papersToRenew(claimId, tx))].flatMap(([key, p]) =>
        p.evidenceDocumentId ? [] : [key]
      );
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
  // Asked for a version that changed since: that link stops working.
  const asked = await withdrawOutdated(tx, claimId, missing, actorId);
  if (!missing.length) {
    await closeForSource(
      tx,
      { dedupeKeys: open.map((t) => t.key) },
      {
        actorId,
        reason: posted
          ? 'The application was posted; no new signature is asked for'
          : 'The new signatures are in',
      }
    );
    return;
  }
  const since = (key: string) => {
    const at = asked.get(key);
    return at ? ` (with the client since ${todayBerlin(at)})` : '';
  };
  const detail = `Signed with the old details: ${missing
    .map((key) => paperLabel(key) + since(key))
    .join(', ')}. ${
    missing.includes('direct_forms')
      ? DIRECT_FORMS_HELP
      : 'Ask the client to sign them in the account under “Sign again”, or confirm signed papers on file. No new pack is built or released before that.'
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
