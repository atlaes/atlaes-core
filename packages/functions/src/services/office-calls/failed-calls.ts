/**
 * Failed calls (handover v1.2 ch. 04, row 04-11): how many tries in a row
 * failed on one enquiry, and after the third a suggestion to write to the
 * office. The suggestion is a staff task for the case manager. Nothing here
 * writes a letter, contacts the client or moves the promised update.
 *
 * A run belongs to one enquiry (`CallItem.key`) and ends when that call
 * reaches the office. Calls logged before migration 0103 have no number and
 * are never counted.
 */

import { and, desc, eq, like } from 'drizzle-orm';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { taskDueDate, type TaskViewer } from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  type Executor,
} from '../staff-tasks/store';

const PREFIX = 'office_call_letter:';

/** Failed tries in a row on this enquiry; 0: none, or it was reached. */
export async function failedInRow(
  tx: Pick<Executor, 'select'>,
  enquiryKey: string | null
): Promise<number> {
  if (!enquiryKey) return 0;
  const [last] = await tx
    .select({
      reached: officeCallLog.reached,
      failed: officeCallLog.failedInRow,
    })
    .from(officeCallLog)
    .where(eq(officeCallLog.enquiryKey, enquiryKey))
    .orderBy(desc(officeCallLog.createdAt))
    .limit(1);
  return last && !last.reached ? (last.failed ?? 0) : 0;
}

/** Once per enquiry: a suggestion the case manager closed stays closed. */
export async function suggestLetter(
  tx: Executor,
  input: {
    claimId: string;
    enquiryKey: string;
    failed: number;
    office: string | null;
    /** Whoever asked for the call. */
    requestedBy: string | null;
    viewer: TaskViewer;
  }
): Promise<string | null> {
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const dedupeKey = `${PREFIX}${input.claimId}:${input.enquiryKey}`;
  const task = await insertTask(tx, {
    claimId: input.claimId,
    type: 'general',
    title: `Decide on a letter to the pension office: ${input.failed} calls failed in a row`,
    detail: `Nobody was reached at ${input.office ?? 'the pension office'}. Nothing was written or sent. If you send a written enquiry, log it on the case. The next call stays planned.`,
    ownerId: await eligibleOwner(tx, 'general', input.requestedBy),
    dueDate: taskDueDate('general', todayBerlin(), closures, 1),
    dedupeKey,
    createdBy: input.viewer.id,
  });
  if (task) return task.id;
  const [open] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(eq(staffTasks.dedupeKey, dedupeKey), eq(staffTasks.status, 'open'))
    )
    .limit(1);
  return open?.id ?? null;
}

/** The office was reached, or written to: no letter to decide on. */
export async function letterNotNeeded(
  tx: Executor,
  where: { claimId: string; enquiryKey?: string },
  by: { actorId: string | null; reason: string },
  status: 'done' | 'cancelled'
): Promise<void> {
  const start = `${PREFIX}${where.claimId}:`;
  if (where.enquiryKey) {
    await closeForSource(
      tx,
      { dedupeKeys: [`${start}${where.enquiryKey}`] },
      by,
      status
    );
    return;
  }
  const rows: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, where.claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${start}%`)
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: rows.flatMap((r) => r.key ?? []) },
    by,
    status
  );
}
