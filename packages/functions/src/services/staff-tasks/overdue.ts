/**
 * One alert to a manager per overdue task (handover v1.2 ch. 02, "Cover,
 * team totals and escalation"): a letter received Monday is due Tuesday,
 * overdue Wednesday and flagged Thursday morning. Shown in the platform
 * only; nothing here sends anything.
 *
 *  - Counted from the due date, so opening, assigning or covering the task
 *    changes nothing.
 *  - Once per task: moving the due date afterwards takes the task off the
 *    managers' list until the new date is missed as well, and does not
 *    alert again. Only reopening the task starts over.
 *  - Who gets it is decided at that moment and kept in the history. When
 *    that person is away or no manager any more, their stand-in sees it, or
 *    else every manager.
 */

import {
  and,
  asc,
  eq,
  isNull,
  lt,
  not,
  inArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  staffTaskEvents,
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import {
  effectiveOwnerOf,
  managerOnDuty,
  type CoverRules,
} from '../../utils/staff-cover';
import { overdueAlertDay } from '../../utils/staff-tasks';
import {
  OpsSettingsService,
  type StaffOverdueAlertSetting,
} from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import { loadCover } from './cover';
import { addEvents, type Executor } from './store';

async function managers(): Promise<string[]> {
  const staff = await StaffRolesService.list();
  return staff.filter((s) => s.role === 'manager').map((s) => s.id);
}

/**
 * The manager for the alert about a task: the one in Settings, or their
 * stand-in, but never whoever has the task. Null: every manager.
 */
export function alertRecipient(
  task: { ownerId: string | null; type: string },
  setting: Pick<StaffOverdueAlertSetting, 'managerId' | 'otherManagerId'>,
  managerIds: string[],
  cover: CoverRules
): string | null {
  if (!setting.managerId) return null;
  const busy = [task.ownerId, effectiveOwnerOf(cover, task.ownerId, task.type)];
  const free = (id: string | null) => {
    const onDuty =
      id && managerIds.includes(id) ? managerOnDuty(cover, id) : null;
    return onDuty && !busy.includes(onDuty) ? onDuty : null;
  };
  const chosen = free(setting.managerId) ?? free(setting.otherManagerId);
  if (chosen) return chosen;
  const rest = [...new Set(managerIds.map(free))].filter((id) => id !== null);
  return rest.length === 1 ? rest[0] : null;
}

/** Open tasks to alert about today, the longest overdue first. */
async function due(
  exec: Executor,
  today: IsoDate,
  lock: boolean
): Promise<{ tasks: StaffTaskRow[]; setting: StaffOverdueAlertSetting }> {
  const { overdueAlert, closures } =
    await OpsSettingsService.forStaffTasks(exec);
  const query = exec
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        isNull(staffTasks.overdueAlertedAt),
        lt(staffTasks.dueDate, today)
      )
    )
    .orderBy(asc(staffTasks.dueDate), asc(staffTasks.id));
  const rows: StaffTaskRow[] = await (lock ? query.for('update') : query);
  return {
    setting: overdueAlert,
    tasks: rows.filter(
      (t) =>
        overdueAlertDay(t.dueDate, overdueAlert.afterWorkingDays, closures) <=
        today
    ),
  };
}

/**
 * The daily pass: all tasks in one transaction, one flag and one history
 * entry each. Safe to repeat and to run twice at the same time.
 */
export async function alertOverdue(
  today: IsoDate = todayBerlin()
): Promise<number> {
  const [cover, managerIds] = await Promise.all([loadCover(today), managers()]);
  return db.transaction(async (tx: any) => {
    const { tasks, setting } = await due(tx, today, true);
    const now = new Date();
    for (const task of tasks) {
      await tx
        .update(staffTasks)
        .set({ overdueAlertedAt: now })
        .where(eq(staffTasks.id, task.id));
      await addEvents(
        tx,
        task.id,
        null,
        [
          {
            action: 'overdue_alerted',
            to: alertRecipient(task, setting, managerIds, cover),
          },
        ],
        now
      );
    }
    return tasks.length;
  });
}

/** How many the next daily pass would alert about if it ran now. */
export async function overdueToAlert(
  today: IsoDate = todayBerlin()
): Promise<number> {
  return (await due(db, today, false)).tasks.length;
}

/** The alerts for this manager, as a condition for StaffTasksService.list. */
export async function teamAlertsFor(
  managerId: string,
  today: IsoDate = todayBerlin()
): Promise<SQL | undefined> {
  const [cover, managerIds] = await Promise.all([loadCover(today), managers()]);
  const elsewhere = managerIds.filter((id) => {
    const onDuty = managerOnDuty(cover, id);
    return id !== managerId && onDuty !== null && onDuty !== managerId;
  });
  const recipient = sql`(select ${staffTaskEvents.toValue} from ${staffTaskEvents} where ${staffTaskEvents.taskId} = ${staffTasks.id} and ${staffTaskEvents.action} = 'overdue_alerted' order by ${staffTaskEvents.createdAt} desc limit 1)`;
  return and(
    sql`${staffTasks.overdueAlertedAt} is not null`,
    lt(staffTasks.dueDate, today),
    elsewhere.length
      ? not(inArray(sql`coalesce(${recipient}, '')`, elsewhere))
      : undefined
  );
}
