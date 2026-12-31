/** Whether the client was told a shorter rhythm than the usual one. */

import { and, eq } from 'drizzle-orm';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { db } from '../../utils/db';
import { intervalLimit } from './complaint-draft';

/** `intervalLimit` for a claim whose sent updates are not loaded. */
export async function updateLimit(claimId: string): Promise<number | null> {
  const [told] = await db
    .select({ id: clientUpdateTasks.id })
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, claimId),
        eq(clientUpdateTasks.templateKey, 'M6A'),
        eq(clientUpdateTasks.status, 'sent')
      )
    )
    .limit(1);
  return intervalLimit({ sent: told ? ['M6A'] : [] });
}
