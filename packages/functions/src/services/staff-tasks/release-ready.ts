/**
 * "Release to the law firm": the staff task for an approved GPR claim whose
 * filing date has come (launch handover v1.2 ch. 13, "Reaching the filing
 * date may create a readiness task"). It only reminds; the release is a
 * person's (services/firm-release.ts).
 *
 * Opened by the daily job (a1002-watch.ts), which also writes into it when
 * the date on the A1002 is missing or too old: one task per case. Closed by
 * the release, and as soon as the claim is no longer ready (a hold, a
 * correction, a later date, the claim ended).
 */

import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { endedState, type EndedState } from '../claim-ended';
import { isoToday } from '../claim-review-rules';
import { enclosuresNotOnFile } from '../survivor-enclosures';
import { SURVIVOR_CLAIM_TYPE } from '../survivor-claim';
import { packNotByHand } from '../survivor-pack';
import { guarded } from './guarded';
import { closeForSource, openForSource, type Executor } from './store';

const releaseKey = (claimId: string) => `firm_release:${claimId}`;

/**
 * GPR; without a case type only when it can be nothing else. Rows are
 * compared once more with resolveCaseType where they are read.
 */
export const gprClaim = sql`(${claimsTable.caseType} = 'drv_refund' or (${claimsTable.caseType} is null and ${claimsTable.applicationId} is not null and ${claimsTable.pensionType} is distinct from 'private'))`;

/** Approved, open, not with the firm, no hold, the date has come. */
const ready = (today: string) =>
  and(
    gprClaim,
    eq(claimsTable.reviewStatus, 'approved'),
    inArray(claimsTable.status, ['submitted', 'processing']),
    or(
      isNull(claimsTable.handlingRoute),
      eq(claimsTable.handlingRoute, 'law_firm')
    ),
    or(
      isNull(claimsTable.lawFirmReleasedAt),
      isNotNull(claimsTable.lawFirmStoppedAt)
    ),
    isNull(claimsTable.lawFirmSubmittedAt),
    isNull(claimsTable.submissionHold),
    // Prepared by hand, not released here.
    packNotByHand,
    or(isNull(claimsTable.fileFrom), lte(claimsTable.fileFrom, today)),
    sql`${endedState} is null`
  );

/** Also the certificates a survivor pack cannot go without. */
async function isReady(
  exec: Executor,
  claimId: string,
  today: string
): Promise<boolean> {
  const [row] = await exec
    .select({ claimType: claimsTable.claimType })
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), ready(today)));
  if (!row) return false;
  return (
    row.claimType !== SURVIVOR_CLAIM_TYPE ||
    !(await enclosuresNotOnFile(claimId, exec)).length
  );
}

export function closeReleaseTask(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string },
  status: 'done' | 'cancelled' = 'done'
): Promise<void> {
  return guarded(exec, 'release task', { claimId }, async (tx) => {
    await closeForSource(tx, { dedupeKeys: [releaseKey(claimId)] }, by, status);
  });
}

/** Closes the task of a claim that is not ready any more; opens nothing. */
export function closeReleaseTaskUnlessReady(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'release task', { claimId }, async (tx) => {
    if (await isReady(tx, claimId, isoToday())) return;
    const [claim] = await tx
      .select({ ended: sql<EndedState | null>`${endedState}` })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    await closeForSource(
      tx,
      { dedupeKeys: [releaseKey(claimId)] },
      by,
      claim?.ended ? 'cancelled' : 'done'
    );
  });
}

export async function releaseTaskOpen(
  exec: Executor,
  claimId: string
): Promise<boolean> {
  const [row] = await exec
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.dedupeKey, releaseKey(claimId)),
        eq(staffTasks.status, 'open')
      )
    );
  return !!row;
}

/** Has the release task, or gets it with the next daily job. */
export async function readyToRelease(
  exec: Executor,
  claimId: string,
  now = new Date()
): Promise<boolean> {
  return isReady(exec, claimId, isoToday(now));
}

/** Opens the task, or brings its text up to date. */
export async function openReleaseTask(
  tx: Executor,
  claimId: string,
  now: Date,
  /** What else has to be done first; null = nothing. */
  detail: string | null
): Promise<void> {
  await openForSource(tx, {
    type: 'firm_release',
    dedupeKey: releaseKey(claimId),
    source: { type: 'firm_release', id: claimId },
    claimId,
    detail,
    receivedAt: now,
    rule: 'claim_ready_for_firm',
    reopenReason: 'Ready to be released',
  });
}
