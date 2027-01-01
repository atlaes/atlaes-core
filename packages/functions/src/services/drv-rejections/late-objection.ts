/**
 * An objection filed after the verified deadline. It is recorded, because
 * it is a fact, but not without a word: an urgent staff task per filing day
 * and a warning on the rejection. Whether it still helps is for a lawyer;
 * nobody is written to from here.
 */
import { and, eq, like, ne } from 'drizzle-orm';
import type { DrvRejectionRow } from '../../drizzle/schema/drv-rejections';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { formatLongDate } from '../client-updates/schedule';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  lockTask,
  setReopened,
  type Executor,
} from '../staff-tasks/store';

const PREFIX = 'objection_late:';

/** ISO dates compare as text; on the last day it is in time. */
export const isFiledLate = (
  r: Pick<
    DrvRejectionRow,
    | 'state'
    | 'disposition'
    | 'objectionFiledOn'
    | 'objectionDeadline'
    | 'deadlineVerifiedAt'
  >
): boolean =>
  r.state === 'recorded' &&
  r.disposition === 'objection_submitted' &&
  !!r.objectionFiledOn &&
  !!r.objectionDeadline &&
  !!r.deadlineVerifiedAt &&
  r.objectionFiledOn > r.objectionDeadline;

/** After a change of the deadline or of the choice; safe to repeat. */
export async function syncLateObjection(
  tx: Executor,
  r: DrvRejectionRow,
  actorId: string | null
): Promise<void> {
  const key = isFiledLate(r) ? `${PREFIX}${r.id}:${r.objectionFiledOn}` : null;
  const old: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${PREFIX}${r.id}:%`),
        key ? ne(staffTasks.dedupeKey, key) : undefined
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: old.map((t) => t.key!) },
    // Nobody: a task a person completed is told apart by that.
    {
      actorId: null,
      reason: 'The dates were corrected, or it was decided anew',
    }
  );
  if (!key) return;
  const title = 'Objection filed after the deadline: have it checked';
  const created = await insertTask(tx, {
    claimId: r.claimId,
    type: 'general',
    title,
    detail: `The objection was filed on ${formatLongDate(r.objectionFiledOn!)}. The verified deadline was ${formatLongDate(r.objectionDeadline!)}. Check both dates on the documents. If they are right, decide with the law firm what this means for the objection, and what the client is told. Nobody was written to about the late filing.`,
    priority: 'urgent',
    ownerId: await eligibleOwner(tx, 'general', r.ownerId),
    dueDate: todayBerlin(),
    dedupeKey: key,
    createdBy: actorId,
    rule: 'drv_rejection',
  });
  if (created) return;
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, key));
  const task = found ? await lockTask(tx, found.id) : null;
  if (task && task.status !== 'open' && !task.closedBy)
    await setReopened(tx, task, null, title);
}
