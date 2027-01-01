/**
 * The task "Set the next update date", for a case that is no longer held at
 * the law firm and whose client has no date. A date the client has stays due
 * during the hold and after it, so it needs no task of its own. At most one
 * open task per case; nothing is e-mailed by it.
 */

import { and, eq, like } from 'drizzle-orm';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { taskDueDate } from '../utils/staff-tasks';
import {
  caseWithWithdrawal,
  claimCase,
  noNextUpdate,
} from './client-updates/case-columns';
import { clientServiceOwner } from './office-calls/client-proposal';
import { OpsSettingsService } from './ops-settings';
import { todayBerlin } from './payout-flow/deadlines';
import { closeForSource, insertTask } from './staff-tasks/store';

const prefixOf = (claimId: string) => `next_update_date:${claimId}:`;

const openKeys = async (tx: any, claimId: string): Promise<string[]> =>
  (
    await tx
      .select({ key: staffTasks.dedupeKey })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          eq(staffTasks.status, 'open'),
          like(staffTasks.dedupeKey, `${prefixOf(claimId)}%`)
        )
      )
  ).map((t: { key: string }) => t.key);

/**
 * The case is no longer held at the law firm, whatever ended it. Called in
 * the transaction that ends it, with the claim locked and changed already.
 */
export async function askForNextUpdate(
  tx: any,
  claimId: string,
  /** When that stop began: one task for each. */
  stoppedAt: Date,
  actorId: string | null
): Promise<void> {
  const [row] = await tx
    .select(caseWithWithdrawal)
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  // Stopped: also while a rejection is worked on, which has its own task.
  if (!row || row.clientUpdateStoppedAt || noNextUpdate(row)) return;
  if (row.nextClientUpdateDue) return;
  if ((await openKeys(tx, claimId)).length) return;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  await insertTask(tx, {
    claimId,
    type: 'customer_update',
    title: 'Set the next update date',
    detail:
      'The case is no longer held at the law firm. Write to the client under "Client e-mails" on the claim page and give them the date of the next update. Nothing was sent.',
    ownerId: await clientServiceOwner(tx, row, actorId),
    dueDate: taskDueDate('customer_update', todayBerlin(), closures, 0),
    dedupeKey: `${prefixOf(claimId)}${stoppedAt.getTime()}`,
    createdBy: actorId,
    rule: 'firm_hold_ended',
  });
}

/** A date is set, an update went out, or none can be given any more. */
export async function nextUpdateSettled(
  tx: any,
  claimId: string,
  by: { actorId: string | null; reason: string },
  status: 'done' | 'cancelled' = 'done'
): Promise<void> {
  await closeForSource(
    tx,
    { dedupeKeys: await openKeys(tx, claimId) },
    by,
    status
  );
}
