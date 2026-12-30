/** Time and agreement of a call task that has no office action behind it. */

import { eq } from 'drizzle-orm';
import { officeCallPlans } from '../../drizzle/schema/office-calls';
import type { db } from '../../utils/db';

type Executor = Pick<typeof db, 'insert' | 'delete'>;

/** The date was moved by hand: the time agreed for the old one is void. */
export async function dropCallPlan(
  tx: Executor,
  taskId: string
): Promise<void> {
  await tx.delete(officeCallPlans).where(eq(officeCallPlans.taskId, taskId));
}

export async function saveCallPlan(
  tx: Executor,
  taskId: string,
  plan: { time: string | null; agreed: boolean }
): Promise<void> {
  if (!plan.time && !plan.agreed) return dropCallPlan(tx, taskId);
  const values = { ...plan, updatedAt: new Date() };
  await tx
    .insert(officeCallPlans)
    .values({ taskId, ...values })
    .onConflictDoUpdate({ target: officeCallPlans.taskId, set: values });
}
