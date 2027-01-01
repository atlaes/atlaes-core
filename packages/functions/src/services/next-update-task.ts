/**
 * The task "Set the next update date", when a case is no longer held at the
 * law firm and the client has no date, or one that has passed. A date still
 * ahead needs no task while the daily run watches the case: it warns once the
 * date passes. A case taken back from the firm is not watched, so its task is
 * there at once, due by the promised date. At most one open task per case;
 * nothing is e-mailed by it.
 */

import { and, eq, like } from 'drizzle-orm';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { taskDayOnOrBefore, taskDueDate } from '../utils/staff-tasks';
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
  const today = todayBerlin();
  const promised = row.nextClientUpdateDue;
  const ahead = !!promised && promised >= today;
  // As `runDaily` and `listWarnings` choose their cases.
  const watched = !!row.submissionDate || !!row.lawFirmReleasedAt;
  if (ahead && watched) return;
  if ((await openKeys(tx, claimId)).length) return;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const first = taskDueDate('customer_update', today, closures, 0);
  const by = ahead ? taskDayOnOrBefore(promised, closures) : first;
  await insertTask(tx, {
    claimId,
    type: 'customer_update',
    title: 'Set the next update date',
    detail:
      'The case is no longer held at the law firm. Write to the client under "Client e-mails" on the claim page and give them the date of the next update. Nothing was sent.',
    ownerId: await clientServiceOwner(tx, row, actorId),
    dueDate: by > today ? by : first,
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
