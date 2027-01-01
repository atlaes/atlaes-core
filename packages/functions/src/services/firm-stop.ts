/**
 * A case ATLAES needs back from the law firm before it was posted (launch
 * handover v1.2 ch. 03 and ch. 11). Nothing downloaded: the case leaves the
 * portal. A pack the firm has cannot be called back: the case stays there as
 * "Versand gesperrt", without a pack, and the firm can still record a posting
 * that really happened. Nobody writes to the firm.
 *
 * The stop (claims.law_firm_stopped_at) of a pack the firm has opens a
 * hold (correction-holds.ts), whatever caused it. An approval, a date or a
 * daily run does not end it (endStop): staff record whether the firm posted
 * the pack, then press "Resume submission".
 */

import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import {
  correctionHolds,
  type CorrectionHoldRow,
} from '../drizzle/schema/correction-holds';
import { auditLogs } from '../drizzle/schema/shared';
import { whenTableExists } from '../utils/missing-table';
import { openCorrectionHold, waitsForFirm } from './correction-hold-state';
import { syncSignatureTask } from './identity-signature-task';
import { PackVersionsService } from './pack-versions';
import { StaffTaskError } from './staff-tasks';
import { closeForSource } from './staff-tasks/store';
import { addFirmTask } from './firm-task';
import { askForNextUpdate, nextUpdateSettled } from './next-update-task';

type ClaimRow = typeof claimsTable.$inferSelect;

/** Stopped, and the firm has not recorded a posting. */
export const isStopped = (
  c: Pick<ClaimRow, 'lawFirmStoppedAt' | 'lawFirmSubmittedAt'>
): boolean => !!c.lawFirmStoppedAt && !c.lawFirmSubmittedAt;

export const askKey = (claimId: string, since: Date) =>
  `firm_pack_stopped:${claimId}:${since.getTime()}`;

const NO_PACK = {
  submissionPackS3Key: null,
  submissionPackGeneratedAt: null,
  submissionPackManifest: null,
  lawFirmRereleasedUntil: null,
};

/**
 * Takes the case back or, when the firm has a pack, stops it. In the
 * caller's transaction; refused once a posting is recorded.
 */
export async function holdBackFromFirm(
  tx: any,
  claimId: string,
  why: {
    reason: string;
    actorId: string | null;
    /**
     * A correction: the firm keeps the case, also without a download, and
     * the caller records the hold.
     */
    keepInPortal?: boolean;
  }
): Promise<'none' | 'taken_back' | 'stopped'> {
  await PackVersionsService.lockCurrent(tx, claimId);
  const [claim]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (claim.lawFirmSubmittedAt)
    throw new StaffTaskError(
      'The law firm recorded the posting in the meantime. Reload and check again.',
      409,
      'filing_state_changed'
    );
  if (!claim.lawFirmReleasedAt && !claim.submissionPackS3Key) return 'none';
  const now = new Date();
  // Also a pack that was replaced since: the firm still has that copy.
  const had = claim.lawFirmReleasedAt
    ? (claim.lawFirmDownloadedAt ??
      (await PackVersionsService.lastDownloaded(tx, claimId))
        ?.firstDownloadedAt ??
      null)
    : null;
  // Held for a correction already: it goes back with "Resume submission".
  const stays =
    !!had ||
    (!!claim.lawFirmReleasedAt &&
      (!!why.keepInPortal || !!(await openCorrectionHold(claimId, tx))));
  const since = claim.lawFirmStoppedAt ?? now;
  await tx
    .update(claimsTable)
    .set({
      ...NO_PACK,
      ...(stays
        ? { lawFirmStoppedAt: since, lawFirmDownloadedAt: had }
        : {
            lawFirmReleasedAt: null,
            lawFirmReleasedBy: null,
            lawFirmStoppedAt: null,
            lawFirmCaseState: 'new',
            lawFirmOverdueWarnedAt: null,
          }),
      updatedAt: now,
    })
    .where(eq(claimsTable.id, claimId));
  if (!stays && claim.lawFirmStoppedAt)
    await askForNextUpdate(tx, claimId, claim.lawFirmStoppedAt, why.actorId);
  if (stays)
    await nextUpdateSettled(
      tx,
      claimId,
      { actorId: why.actorId, reason: 'The case is held at the law firm' },
      'cancelled'
    );
  await PackVersionsService.supersede(tx, claimId, {
    reason: 'release_withdrawn',
    note: why.reason,
    actorId: why.actorId,
  });
  await tx.insert(auditLogs).values({
    userId: why.actorId,
    action: stays ? 'law_firm_case_stopped' : 'law_firm_case_withdrawn',
    resource: 'claim',
    resourceId: claimId,
    details: {
      firmId: claim.lawFirmId,
      reason: why.reason,
      packDiscarded: !!claim.submissionPackS3Key,
    },
  });
  if (!had) return stays ? 'stopped' : 'taken_back';
  if (!why.keepInPortal) await holdStopped(tx, claimId, why);
  await addFirmTask(tx, {
    claimId,
    title: 'Ask the law firm whether it posted the pack',
    detail: `The firm downloaded the pack on ${had.toISOString().slice(0, 10)}. Its portal now shows “Versand gesperrt” (${why.reason}). Nobody has written to the firm. Record its answer under “Hold for a correction”; the case goes back to it only after that.`,
    key: askKey(claimId, since),
    actorId: why.actorId,
  });
  return 'stopped';
}

/** The firm's answer is recorded on this row. Not when one is open already. */
async function holdStopped(
  tx: any,
  claimId: string,
  why: { reason: string; actorId: string | null }
): Promise<void> {
  if (await openCorrectionHold(claimId, tx)) return;
  const last = await PackVersionsService.lastDownloaded(tx, claimId);
  await whenTableExists(
    () =>
      tx.transaction(async (sub: any) => {
        await sub.insert(correctionHolds).values({
          claimId,
          cause: 'stopped',
          reason: why.reason,
          filingState: 'downloaded',
          downloadedVersion: last?.version ?? null,
          openedBy: why.actorId,
        });
      }),
    undefined
  );
}

/**
 * Ends the stop once the release gate is open (checked by the caller). The
 * release date and the Aktenzeichen stay; the firm needs a new download.
 */
export async function endStop(
  tx: any,
  claimId: string,
  actorId: string | null
): Promise<boolean> {
  // Opening a hold locks the claim, so it is seen here or waits.
  const [locked] = await tx
    .select({ stoppedAt: claimsTable.lawFirmStoppedAt })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (await waitsForFirm(claimId, tx)) return false;
  const now = new Date();
  const ended = await tx
    .update(claimsTable)
    .set({ lawFirmStoppedAt: null, updatedAt: now })
    .where(
      and(
        eq(claimsTable.id, claimId),
        isNotNull(claimsTable.lawFirmStoppedAt),
        isNull(claimsTable.lawFirmSubmittedAt),
        // Stopped or put on hold again since the gate was checked.
        isNull(claimsTable.submissionHold),
        eq(claimsTable.reviewStatus, 'approved')
      )
    )
    .returning({ id: claimsTable.id });
  if (!ended.length) return false;
  await tx.insert(auditLogs).values({
    userId: actorId,
    action: 'law_firm_case_resumed',
    resource: 'claim',
    resourceId: claimId,
    details: {},
  });
  await syncSignatureTask(tx, claimId, actorId);
  await askForNextUpdate(tx, claimId, locked.stoppedAt, actorId);
  return true;
}

const postedKey = (holdId: string) => `correction_posted:${holdId}`;
export const postedKeys = (hold: CorrectionHoldRow) => [postedKey(hold.id)];

/** The old pack was posted: staff handle it at the pension office. */
export const addPostedTask = (
  tx: any,
  hold: CorrectionHoldRow,
  actorId: string | null,
  version: number | null
) =>
  addFirmTask(tx, {
    claimId: hold.claimId,
    title:
      hold.cause === 'stopped'
        ? 'Posted although stopped: decide how to go on'
        : 'Posted before the correction: decide how to correct it',
    detail: `The law firm posted the application${version ? ` (pack version ${version})` : ''} ${hold.cause === 'stopped' ? 'although ATLAES had stopped the case' : 'before the correction was finished'}. The posted pack and its date stay as they are. A manager decides what goes to the pension office and records the outcome under “Hold for a correction”.`,
    key: postedKey(hold.id),
    actorId,
    urgent: true,
  });

/** The firm recorded the posting of a stopped or held case itself. */
export async function postedWhileStopped(
  tx: any,
  claim: ClaimRow,
  hold: CorrectionHoldRow | null,
  date: string,
  version: number | null,
  firmUserId: string
): Promise<void> {
  const reason = `The firm recorded the posting on ${date}${version ? ` (pack version ${version})` : ''}`;
  await closeForSource(
    tx,
    { dedupeKeys: [askKey(claim.id, claim.lawFirmStoppedAt!)] },
    { actorId: null, reason }
  );
  await syncSignatureTask(tx, claim.id, null);
  await askForNextUpdate(tx, claim.id, claim.lawFirmStoppedAt!, null);
  if (!hold) {
    // Stopped before the holds existed.
    await addFirmTask(tx, {
      claimId: claim.id,
      title: 'Posted although stopped: decide how to go on',
      detail: `${reason}. The case was stopped by ATLAES. Decide whether the application has to be corrected or withdrawn at the pension office.`,
      key: `posted_while_stopped:${claim.id}`,
      actorId: null,
      urgent: true,
    });
    return;
  }
  if (hold.firmAnswer !== 'posted')
    await tx
      .update(correctionHolds)
      .set({
        firmAnswer: 'posted',
        copiesSetAside: false,
        postedVersion: version,
        firmAnswerNote: 'Recorded by the law firm in its portal',
        firmAnsweredBy: firmUserId,
        firmAnsweredAt: new Date(),
      })
      .where(eq(correctionHolds.id, hold.id));
  await addPostedTask(tx, hold, null, version);
}
