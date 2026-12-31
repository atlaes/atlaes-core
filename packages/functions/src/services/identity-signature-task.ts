/**
 * The task "Sign again": at most one open task per claim, and only while a
 * paper is missing. Called wherever that can change: a changed detail, a
 * confirmed paper, the firm's answer, a posting, a change of route, a
 * release. Whoever saves a new online signature has to call it too.
 *
 * A second task, "Replace the pack", once nothing is missing any more but
 * the law firm or the dispatch still has a pack with the old details.
 */

import { and, eq, like } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { noteContents } from './document-signing/contents';
import { withdrawOutdated } from './document-signing/outdated';
import { isPosted, packOutOfDate } from './document-signing/pack-current';
import { addFirmTask } from './firm-task';
import { paperLabel } from './identity-correction-rules';
import { papersMissing } from './identity-correction-state';
import { signedByPost } from './paper-originals/state';
import { todayBerlin } from './payout-flow/deadlines';
import { closeForSource } from './staff-tasks/store';
import { isSwitchedOff } from './survivor-pack';

export const SIGN_AGAIN_TASK = 'Sign again: the signed documents changed';
export const DIRECT_FORMS_HELP =
  'The direct pack cannot use a scan. Ask the client to sign the changed forms in the account, under “Sign again”. Until then the direct pack stays blocked.';

export const signatureTaskPrefix = (claimId: string) =>
  `identity_signatures:${claimId}:`;
export const packTaskPrefix = (claimId: string) => `pack_outdated:${claimId}:`;
export const SIGNATURES_IN = 'The new signatures are in';

export async function syncSignatureTask(
  tx: any,
  claimId: string,
  actorId: string | null
): Promise<void> {
  const prefix = signatureTaskPrefix(claimId);
  const [claim]: (typeof claimsTable.$inferSelect)[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim) return;
  if (resolveCaseType(claim) === 'drv_refund') {
    // A form prepared by hand may not count any more. Loaded on use: that
    // folder reaches this file through the packs.
    const { syncManualTask } = await import('./manual-application/state');
    await syncManualTask(tx, claimId, {
      actorId,
      reason: 'Nothing to prepare by hand any more',
    });
  }
  const posted = await isPosted(claim, tx);
  if (!posted) await noteContents(tx, claimId);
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
  // Asked for a version that changed since: that link stops working.
  const asked = await withdrawOutdated(tx, claimId, missing, actorId, posted);
  await syncPackTask(tx, claim, actorId, posted, !missing.length);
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
  const since = (key: string) => {
    const at = asked.get(key);
    return at ? ` (with the client since ${todayBerlin(at)})` : '';
  };
  const names = (keys: Iterable<string>) =>
    [...keys].map(paperLabel).join(', ');
  // Not missing here: these wait for the paper original instead.
  const byPost = await signedByPost(claimId, tx);
  const detail = [
    `The client’s signature is missing on: ${missing
      .map((key) => paperLabel(key) + since(key))
      .join(', ')}.`,
    missing.includes('direct_forms')
      ? DIRECT_FORMS_HELP
      : 'Ask the client to sign in the account under “Sign again”, or confirm signed papers on file there.',
    byPost.size &&
      `Do not ask for these online: they come by post as paper originals (${names(byPost)}).`,
    'No new pack is built or released before that.',
    handedOut(claim) &&
      claim.handlingRoute !== 'direct' &&
      'Until then the law firm can neither download nor post the pack it has. Nobody writes to the firm by itself.',
  ]
    .filter(Boolean)
    .join(' ');
  if (!open.length)
    await addFirmTask(tx, {
      claimId,
      title: SIGN_AGAIN_TASK,
      detail,
      key: `${prefix}${Date.now()}`,
      actorId,
      rule: 'identity_corrected',
    });
  else if (open[0].detail !== detail)
    await tx
      .update(staffTasks)
      .set({ title: SIGN_AGAIN_TASK, detail, updatedAt: new Date() })
      .where(eq(staffTasks.id, open[0].id));
}

/** The pack left the check: with the firm, or released for dispatch. */
const handedOut = (claim: typeof claimsTable.$inferSelect): boolean =>
  !!claim.submissionPackS3Key &&
  (claim.handlingRoute !== 'direct' || !!claim.directPackReleasedAt);

async function syncPackTask(
  tx: any,
  claim: typeof claimsTable.$inferSelect,
  actorId: string | null,
  posted: boolean,
  /** Every signature is there. */
  signed: boolean
): Promise<void> {
  const prefix = packTaskPrefix(claim.id);
  const open: { key: string }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claim.id),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${prefix}%`)
      )
    );
  if (
    !posted &&
    signed &&
    handedOut(claim) &&
    (await packOutOfDate(claim.id, tx))
  ) {
    const off = await isSwitchedOff(claim.id, tx);
    if (!open.length)
      await addFirmTask(tx, {
        claimId: claim.id,
        title: off
          ? 'Survivor packs are switched off: the firm still has a pack'
          : 'Replace the pack: it shows the old details',
        detail: off
          ? 'The setting “Survivor packs” was switched off after this pack was built. The law firm can neither download nor post it. Prepare the pack by hand and agree with the firm how it gets it, or switch the setting on again. Nobody writes to the firm by itself.'
          : claim.handlingRoute === 'direct'
            ? 'The released pack is out of date and cannot be recorded as sent. Withdraw the release, generate the pack again and release it.'
            : 'The law firm can neither download nor post the pack it has. Reset the submission pack, so that the next download builds a new one. If the firm already posted the old one, open a “Hold for a correction” and record its answer. Nobody writes to the firm by itself.',
        key: `${prefix}${Date.now()}`,
        actorId,
        rule: 'identity_corrected',
      });
    return;
  }
  await closeForSource(
    tx,
    { dedupeKeys: open.map((t) => t.key) },
    {
      actorId,
      reason: posted
        ? 'The application was posted; the pack stays as it was sent'
        : 'The old pack is not used any more',
    }
  );
}
