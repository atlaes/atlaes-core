/** How many items of each trial run are deleted. Only reads. */

import { and, count, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { retentionDeletions } from '../../drizzle/schema/retention-deletion';

export async function deletedByBatch(
  ids: string[]
): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: retentionDeletions.batchId, n: count() })
    .from(retentionDeletions)
    .where(
      and(
        inArray(retentionDeletions.batchId, ids),
        eq(retentionDeletions.result, 'deleted')
      )
    )
    .groupBy(retentionDeletions.batchId);
  return new Map(
    rows.flatMap((r: { id: string | null; n: number }) =>
      r.id ? [[r.id, r.n] as [string, number]] : []
    )
  );
}
