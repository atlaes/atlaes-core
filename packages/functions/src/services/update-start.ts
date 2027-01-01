/**
 * When this platform got the staff tasks and the daily jobs that open them
 * (the big update of January 2027; on staging 30 Dec 2026). What was under
 * way before that is not raised by a daily job: a manager sees it under
 * "After the update" and opens the tasks there (services/move-check).
 *
 * The moment is the row that migration 0073 wrote for the list of daily
 * jobs. Production runs all migrations in one go, so it is the moment of
 * the update there. Without the row no staff task counts as older; what
 * reaches a client waits instead (payout-emails/older.ts, the invoice check
 * of payout-flow), and the daily payout job reports it.
 */
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { scheduledRuns } from '../drizzle/schema/scheduled-runs';

export const UPDATE_MARK = '_recording_began';

export async function updateStart(exec: any = db): Promise<Date | null> {
  const [row] = await exec
    .select({ at: scheduledRuns.startedAt })
    .from(scheduledRuns)
    .where(eq(scheduledRuns.job, UPDATE_MARK))
    .orderBy(scheduledRuns.startedAt)
    .limit(1);
  return row?.at ?? null;
}

/**
 * The new code runs a little before the migrations: what came in during the
 * deploy is new work.
 */
const DEPLOY_MS = 2 * 3_600_000;

/** Any of these happened after the update, or nobody knows when: new work. */
export const sinceUpdate = (
  start: Date | null,
  ...moments: (Date | null)[]
): boolean => {
  const known = moments.filter((m) => m !== null);
  return (
    !start ||
    !known.length ||
    known.some((m) => m.getTime() >= start.getTime() - DEPLOY_MS)
  );
};
