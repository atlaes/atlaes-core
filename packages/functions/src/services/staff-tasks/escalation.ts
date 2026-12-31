/**
 * Working day 12 of a missing payment or Bescheid (launch handover ch. 07):
 * the task goes to the responsible senior person. The two people are chosen
 * under Settings; without them the task keeps its owner.
 */

import { desc, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  payoutTasks,
  refundFollowUps,
} from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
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
 * Is the owner written on the list this person? It is free text there: the
 * full name, the first name or the e-mail address. Pure.
 */
export function isNamed(written: string | null, p: TaskPerson): boolean {
  const w = written?.trim().toLowerCase();
  if (!w) return false;
  const name = p.name?.trim().toLowerCase() ?? '';
  return w === p.email.toLowerCase() || w === name || w === name.split(' ')[0];
}

/** The owner the list shows for an item nobody has as a task. */
async function writtenOwner(
  tx: any,
  claimId: string,
  key: string
): Promise<string | null> {
  const rows = await tx
    .select({ owner: refundFollowUps.owner, key: refundFollowUps.itemKey })
    .from(refundFollowUps)
    .where(eq(refundFollowUps.claimId, claimId))
    .orderBy(desc(refundFollowUps.createdAt));
  const last = rows.find(
    (r: { owner: string | null; key: string }) => r.key === key && r.owner
  );
  if (last) return last.owner;
  const [c] = await tx
    .select({ owner: claimCase.communicationOwner })
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  return c?.owner ?? null;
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
    let owner = task.ownerId;
    if (!owner && escalateTo.first) {
      const first = (await people([escalateTo.first])).get(escalateTo.first);
      const written = await writtenOwner(tx, alert.claimId, alertKey);
      if (first && isNamed(written, first)) owner = first.id;
    }
    // Somebody who left or may not have such tasks gets none.
    const next = await eligibleOwner(
      tx,
      task.type,
      escalationOwner(owner, escalateTo)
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
