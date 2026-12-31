/**
 * What ends or holds back the reminders of a claim, whatever is owed.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { users } from '../../drizzle/schema/shared';
import { endedState } from '../claim-ended';
import type { Executor } from '../staff-tasks/store';

/** For queries on claimsTable: what is missing after that has its own path. */
export const notFiled = and(
  isNull(claimsTable.lawFirmSubmittedAt),
  sql`${claimsTable}.submission_date is null`
);

/**
 * Withdrawn, rejected or completed, or the account or the claim is deleted:
 * no e-mail, no staff task, and an open task closes.
 */
export async function isStopped(
  exec: Pick<Executor, 'select'>,
  claimId: string
): Promise<boolean> {
  const [claim] = await exec
    .select({ ended: sql`${endedState}`, deletedAt: users.deletedAt })
    .from(claimsTable)
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return !claim || !!claim.ended || !!claim.deletedAt;
}

/**
 * MERGE WITH LANE X7 (objections): replace the body with
 *   return hasPendingObjection(claimId, exec);
 * from services/objections/state.ts and switch on the skipped test "an
 * objection filed with the pension office" in client-reminders.db.test.ts.
 * While an objection is pending no reminder and no new task starts.
 */
export async function objectionPending(
  _claimId: string,
  /** A change of a request asks inside its own transaction. */
  _exec: Pick<Executor, 'select'> = db
): Promise<boolean> {
  return false;
}
