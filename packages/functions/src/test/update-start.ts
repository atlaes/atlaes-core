import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { scheduledRuns } from '../drizzle/schema/scheduled-runs';
import { UPDATE_MARK, updateStart } from '../services/update-start';

/** Moves the update start, or removes it. Returns what it was before. */
export async function setUpdateStart(at: Date | null): Promise<Date | null> {
  const before = await updateStart();
  await db.delete(scheduledRuns).where(eq(scheduledRuns.job, UPDATE_MARK));
  if (at)
    await db.insert(scheduledRuns).values({
      id: randomUUID(),
      job: UPDATE_MARK,
      startedAt: at,
      finishedAt: at,
      status: 'ok',
    });
  return before;
}
