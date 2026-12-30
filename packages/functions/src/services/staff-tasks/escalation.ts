/**
 * Working day 12 of a missing payment or Bescheid (launch handover ch. 07):
 * the task goes to the responsible senior person. The two people are chosen
 * under Settings; without them the task keeps its owner.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  payoutTasks,
  refundFollowUps,
} from '../../drizzle/schema/payout-emails';
import { OpsSettingsService } from '../ops-settings';
import { addEvents, eligibleOwner, lockTask } from './store';
import { people, type TaskPerson } from '.';

export interface EscalationPeople {
  /** Gets the task, unless it is theirs already. */
  first: string | null;
  /** Gets it when the first person had it. */
  second: string | null;
}

/** Who takes over; null: the owner stays. Pure. */
export function escalationOwner(
  owner: string | null,
  p: EscalationPeople
): string | null {
  const next = owner && owner === p.first ? p.second : p.first;
  return next && next !== owner ? next : null;
}

/**
 * Hands the task of a payout alert over and returns the new owner. Called
 * once per alert (`markEscalated`); what was recorded before stays.
 */
export async function escalateTask(
  alertKey: string
): Promise<TaskPerson | null> {
  const { escalateTo } = await OpsSettingsService.refundDocuments();
  return db.transaction(async (tx: any) => {
    const [alert] = await tx
      .select()
      .from(payoutTasks)
      .where(eq(payoutTasks.dedupeKey, alertKey));
    const [found] = alert
      ? await tx
          .select({ id: staffTasks.id })
          .from(staffTasks)
          .where(eq(staffTasks.dedupeKey, `payout_task:${alert.id}`))
      : [];
    if (!found) return null;
    const task = await lockTask(tx, found.id);
    if (!task) return null;
    // Somebody who left or may not have such tasks gets none.
    const next = await eligibleOwner(
      tx,
      task.type,
      escalationOwner(task.ownerId, escalateTo)
    );
    if (!next) return null;
    await tx
      .update(staffTasks)
      .set({ ownerId: next, updatedAt: new Date() })
      .where(eq(staffTasks.id, task.id));
    await addEvents(tx, task.id, null, [
      {
        action: task.ownerId ? 'reassigned' : 'assigned',
        from: task.ownerId,
        to: next,
        reason: 'Escalated: still missing',
      },
    ]);
    const person = (await people([next])).get(next) ?? null;
    // The owner on the list of missing payments and decisions.
    if (person)
      await tx.insert(refundFollowUps).values({
        claimId: alert.claimId,
        itemKey: alertKey,
        owner: (person.name ?? person.email).slice(0, 100),
      });
    return person;
  });
}
