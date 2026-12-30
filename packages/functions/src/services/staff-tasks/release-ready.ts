/**
 * "Release to the law firm": the staff task for an approved GPR claim whose
 * filing date has come (launch handover v1.2 ch. 13, "Reaching the filing
 * date may create a readiness task"). It only reminds; the release is a
 * person's (services/firm-release.ts).
 *
 * Opened by the daily job. Closed by the release, and as soon as the claim
 * is no longer ready (a hold, a correction, a later date, the claim ended).
 */

import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { endedState, type EndedState } from '../claim-ended';
import { isoToday } from '../claim-review-rules';
import { guarded } from './guarded';
import { closeForSource, openForSource, type Executor } from './store';

const releaseKey = (claimId: string) => `firm_release:${claimId}`;

/** Approved, open, not with the firm, no hold, the date has come. */
const ready = (today: string) =>
  and(
    eq(claimsTable.caseType, 'drv_refund'),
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
    sql`${claimsTable.claimType} is distinct from 'surviving_spouse'`,
    or(isNull(claimsTable.fileFrom), lte(claimsTable.fileFrom, today)),
    sql`${endedState} is null`
  );

export function closeReleaseTask(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string },
  status: 'done' | 'cancelled' = 'done'
): Promise<void> {
  return guarded(exec, 'release task', { claimId }, async (tx) => {
    await closeForSource(
      tx,
      { dedupeKeys: [releaseKey(claimId)] },
      by,
      status
    );
  });
}

/** Closes the task of a claim that is not ready any more; opens nothing. */
export function closeReleaseTaskUnlessReady(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'release task', { claimId }, async (tx) => {
    const [still] = await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(and(eq(claimsTable.id, claimId), ready(isoToday())));
    if (still) return;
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

/** Daily: a task for every claim that is ready. Returns how many are. */
export async function openReleaseTasks(now = new Date()): Promise<number> {
  const claims: { id: string }[] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(ready(isoToday(now)));
  for (const { id } of claims)
    await guarded(db, 'release task', { claimId: id }, (tx) =>
      openForSource(tx, {
        type: 'firm_release',
        dedupeKey: releaseKey(id),
        source: { type: 'firm_release', id },
        claimId: id,
        receivedAt: now,
        rule: 'claim_ready_for_firm',
        reopenReason: 'Ready to be released',
      })
    );
  return claims.length;
}
