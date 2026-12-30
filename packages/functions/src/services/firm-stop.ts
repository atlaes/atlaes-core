/**
 * A case ATLAES needs back from the law firm before it was posted (launch
 * handover v1.2 ch. 03 and ch. 11). Nothing downloaded: the case leaves the
 * portal. A pack the firm has cannot be called back: the case stays there as
 * "Versand gesperrt", without a pack, and the firm can still record a posting
 * that really happened. Nobody writes to the firm.
 *
 * The stop (claims.law_firm_stopped_at) ends only through the ordinary
 * release gate: hold, ATLAES check and filing date (endStop). While the
 * case is held for a correction (correction-holds.ts) not even then: staff
 * resume it once the firm has answered.
 */

import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import { auditLogs } from '../drizzle/schema/shared';
import { taskDueDate } from '../utils/staff-tasks';
import { openCorrectionHold } from './correction-hold-state';
import { OpsSettingsService } from './ops-settings';
import { PackVersionsService } from './pack-versions';
import { addDaysIso, todayBerlin } from './payout-flow/deadlines';
import { StaffTaskError } from './staff-tasks';
import { closeForSource, eligibleOwner, insertTask } from './staff-tasks/store';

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

export async function addFirmTask(
  tx: any,
  t: {
    claimId: string;
    title: string;
    detail: string;
    key: string;
    actorId: string | null;
    urgent?: boolean;
    /** What opened it; the stop itself without one. */
    rule?: string;
  }
): Promise<void> {
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  await insertTask(tx, {
    claimId: t.claimId,
    type: 'general',
    title: t.title,
    detail: t.detail,
    priority: t.urgent ? 'urgent' : 'normal',
    ownerId: await eligibleOwner(tx, 'general', t.actorId),
    dueDate: taskDueDate('general', addDaysIso(todayBerlin(), 1), closures),
    dedupeKey: t.key,
    createdBy: t.actorId,
    rule: t.rule ?? 'firm_pack_stopped',
  });
}

/**
 * Takes the case back or, when the firm has a pack, stops it. In the
 * caller's transaction; refused once a posting is recorded.
 */
export async function holdBackFromFirm(
  tx: any,
  claimId: string,
  why: {
    reason: string;
    actorId: string;
    /** A correction: the firm keeps the case, also without a download. */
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
  const stays = !!had || (!!why.keepInPortal && !!claim.lawFirmReleasedAt);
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
  await addFirmTask(tx, {
    claimId,
    title: 'Ask the law firm whether it posted the pack',
    detail: `The firm downloaded the pack on ${had.toISOString().slice(0, 10)}. Its portal now shows “Versand gesperrt” (${why.reason}). Nobody has written to the firm.`,
    key: askKey(claimId, since),
    actorId: why.actorId,
  });
  return 'stopped';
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
  await tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (await openCorrectionHold(claimId, tx)) return false;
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
  return true;
}

/** The firm posted a stopped case: its question is answered, staff decide. */
export async function postedWhileStopped(
  tx: any,
  claim: ClaimRow,
  date: string,
  version: number | null
): Promise<void> {
  const reason = `The firm recorded the posting on ${date}${version ? ` (pack version ${version})` : ''}`;
  await closeForSource(
    tx,
    { dedupeKeys: [askKey(claim.id, claim.lawFirmStoppedAt!)] },
    { actorId: null, reason }
  );
  await addFirmTask(tx, {
    claimId: claim.id,
    title: 'Posted although stopped: decide how to go on',
    detail: `${reason}. The case was stopped by ATLAES. Decide whether the application has to be corrected or withdrawn at the pension office.`,
    key: `posted_while_stopped:${claim.id}`,
    actorId: null,
    urgent: true,
  });
}
