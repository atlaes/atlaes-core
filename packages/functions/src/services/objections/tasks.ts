/**
 * Staff tasks of an objection. They follow the record and close with it:
 *
 *   objection_update:<objection>:<message>  a draft for the client waits;
 *                                           closed while an undecided
 *                                           withdrawal holds the message,
 *                                           see drv-rejections/held-message
 *   objection_review:<objection>            the one six-month review
 *                                           (type `senior_review`, as for
 *                                           every other claim)
 *   objection_decided:<objection>           a new decision came in, and the
 *                                           outcome is not recorded
 *
 * Shown in the platform only, never mailed.
 */

import { and, eq, inArray, like } from 'drizzle-orm';
import {
  drvObjections,
  type DrvObjectionRow,
} from '../../drizzle/schema/drv-objections';
import {
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { taskDueDate } from '../../utils/staff-tasks';
import { reviewDay } from '../../utils/objections';
import { claimCase, isClosedCase } from '../client-updates/case-columns';
import { formatLongDate } from '../client-updates/schedule';
import { updatesHeld } from '../client-updates/withdrawal-hold';
import { clientServiceOwner } from '../office-calls/client-proposal';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  insertTask,
  lockTask,
  openForSource,
  setReopened,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';
import { isPending, laterDecision } from './state';

type By = { actorId: string | null; reason: string };
const SYSTEM: By = { actorId: null, reason: 'Checked again' };

export const reviewKey = (id: string) => `objection_review:${id}`;
export const decidedKey = (id: string) => `objection_decided:${id}`;
const ON_HOLD = 'On hold: the client withdrew from the contract';
const HOLD_OVER = 'The withdrawal no longer holds the message';
const updatePrefix = (id: string) => `objection_update:${id}:`;

/** Locked with its rejection, the rejection first. */
export async function lockObjection(
  tx: any,
  where: { id: string } | { rejectionId: string }
): Promise<{ o: DrvObjectionRow; r: DrvRejectionRow } | null> {
  let rejectionId = 'rejectionId' in where ? where.rejectionId : null;
  if ('id' in where) {
    const [found] = await tx
      .select({ rejectionId: drvObjections.rejectionId })
      .from(drvObjections)
      .where(eq(drvObjections.id, where.id));
    rejectionId = found?.rejectionId ?? null;
  }
  if (!rejectionId) return null;
  const [r] = await tx
    .select()
    .from(drvRejections)
    .where(eq(drvRejections.id, rejectionId))
    .for('update');
  const [o] = await tx
    .select()
    .from(drvObjections)
    .where(eq(drvObjections.rejectionId, rejectionId))
    .for('update');
  return r && o ? { o, r } : null;
}

async function syncUpdateTask(
  tx: any,
  o: DrvObjectionRow,
  r: DrvRejectionRow,
  by: By
): Promise<void> {
  const open: { key: string }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${updatePrefix(o.id)}%`)
      )
    );
  const [draft] = isPending(o, r)
    ? await tx
        .select()
        .from(drvRejectionMessages)
        .where(
          and(
            eq(drvRejectionMessages.rejectionId, r.id),
            inArray(drvRejectionMessages.status, ['draft', 'sending'])
          )
        )
        .limit(1)
    : [];
  if (!draft) {
    await closeForSource(tx, { dedupeKeys: open.map((t) => t.key) }, by);
    return;
  }
  // It cannot be sent now. The task of the withdrawal says what to do.
  if (await updatesHeld(r.claimId!, tx)) {
    await closeForSource(
      tx,
      { dedupeKeys: open.map((t) => t.key) },
      { actorId: by.actorId, reason: ON_HOLD },
      'cancelled'
    );
    return;
  }
  // Written again before it was sent: the same piece of work.
  if (open.length) return;
  const [row] = await tx
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, r.claimId!));
  if (!row) return;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const today = todayBerlin();
  const first = draft.kind === 'objection_submitted';
  const due = !first && row.nextClientUpdateDue;
  const dueDate =
    due && due > today
      ? due
      : taskDueDate('customer_update', today, closures, 0);
  const dedupeKey = `${updatePrefix(o.id)}${draft.id}`;
  const [held]: StaffTaskRow[] = await tx
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.dedupeKey, dedupeKey),
        eq(staffTasks.closeReason, ON_HOLD)
      )
    )
    .for('update');
  if (held) {
    if (!isClosedCase(row))
      await setReopened(tx, held, by.actorId, HOLD_OVER, {
        dueDate,
        receivedAt: new Date(),
      });
    return;
  }
  await insertTask(tx, {
    claimId: r.claimId,
    type: 'customer_update',
    title: first
      ? 'Objection submitted: check and send the e-mail to the client'
      : 'Objection pending: check and send the client update',
    detail:
      'The draft is under “DRV rejection” on the claim. Nothing is sent until you send it.',
    ownerId: await clientServiceOwner(tx, row, by.actorId),
    dueDate,
    source: { type: 'drv_objection', id: o.id },
    dedupeKey,
    createdBy: by.actorId,
    rule: 'drv_objection',
  });
}

/** Once per objection; only a manager's decision or the end closes it. */
async function syncReviewTask(
  tx: any,
  o: DrvObjectionRow,
  r: DrvRejectionRow,
  by: By
): Promise<void> {
  const key = reviewKey(o.id);
  if (!isPending(o, r) || o.reviewDecision) {
    await closeForSource(
      tx,
      { dedupeKeys: [key] },
      by,
      o.reviewDecision ? 'done' : 'cancelled'
    );
    return;
  }
  const { reviewMonths } = await OpsSettingsService.objections();
  const due = reviewDay(o.filedOn!, reviewMonths);
  if (!o.reviewOpenedAt && todayBerlin() < due) return;
  await openForSource(tx, {
    type: 'senior_review',
    dedupeKey: key,
    source: { type: 'drv_objection', id: o.id },
    claimId: r.claimId,
    title: `Objection still pending after ${reviewMonths} months: enquire or wait`,
    detail: `The objection was filed on ${formatLongDate(o.filedOn!)}. Decide under “DRV rejection” on the claim whether to ask the pension office or to wait. Nothing is sent to the office by itself, and this review comes once.`,
    receivedAt: new Date(),
    dueDate: due > todayBerlin() ? due : todayBerlin(),
    rule: 'drv_objection',
    actorId: by.actorId,
    reopenReason: by.reason,
  });
  if (!o.reviewOpenedAt)
    await tx
      .update(drvObjections)
      .set({ reviewOpenedAt: new Date(), updatedAt: new Date() })
      .where(eq(drvObjections.id, o.id));
}

async function syncDecidedTask(
  tx: any,
  o: DrvObjectionRow,
  r: DrvRejectionRow,
  by: By
): Promise<void> {
  const key = decidedKey(o.id);
  if (!isPending(o, r) || (await laterDecision(r, tx)) !== 'decided') {
    await closeForSource(tx, { dedupeKeys: [key] }, by);
    return;
  }
  await openForSource(tx, {
    type: 'rejection_review',
    dedupeKey: key,
    source: { type: 'drv_objection', id: o.id },
    claimId: r.claimId,
    title: 'New DRV decision: record the outcome of the objection',
    detail:
      'A decision came in while the objection was pending. The updates to the client wait until the outcome is recorded under “DRV rejection” on the claim.',
    receivedAt: new Date(),
    rule: 'drv_objection',
    actorId: by.actorId,
    reopenReason: by.reason,
  });
}

/** All tasks as the record says; safe to repeat. The row is locked. */
export async function syncObjectionTasks(
  tx: any,
  o: DrvObjectionRow,
  r: DrvRejectionRow,
  by: By
): Promise<void> {
  await syncUpdateTask(tx, o, r, by);
  await syncReviewTask(tx, o, r, by);
  await syncDecidedTask(tx, o, r, by);
  // A letter filed to another claim takes its objection along.
  const moved = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        eq(staffTasks.sourceType, 'drv_objection'),
        eq(staffTasks.sourceId, o.id)
      )
    );
  for (const { id } of moved) {
    const task = await lockTask(tx, id);
    if (task && task.claimId !== r.claimId)
      await updateFacts(tx, task, by.actorId, { claimId: r.claimId });
  }
}

/**
 * A withdrawal arrived or its hold ended: "check and send" closes, or opens
 * again. Nothing to do for an objection that is not pending.
 */
export async function syncHeldUpdateTasks(
  claimId: string,
  actorId: string | null
): Promise<void> {
  const held = await updatesHeld(claimId);
  const concerned: { id: string | null }[] = await db
    .selectDistinct({ id: staffTasks.sourceId })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.sourceType, 'drv_objection'),
        like(staffTasks.dedupeKey, 'objection_update:%'),
        held
          ? eq(staffTasks.status, 'open')
          : eq(staffTasks.closeReason, ON_HOLD)
      )
    );
  for (const { id } of concerned)
    if (id)
      await refreshObjection(
        db,
        { id },
        { actorId, reason: held ? ON_HOLD : HOLD_OVER }
      );
}

/** The daily check, and after a message to the client was written or sent. */
export async function refreshObjection(
  exec: Executor,
  where: { id: string } | { rejectionId: string },
  by: By = SYSTEM
): Promise<void> {
  return guarded(exec, 'objection', { ...where }, async (tx) => {
    const found = await lockObjection(tx, where);
    if (found) return syncObjectionTasks(tx, found.o, found.r, by);
    if (!('id' in where)) return;
    const gone: { key: string | null }[] = await tx
      .select({ key: staffTasks.dedupeKey })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.sourceType, 'drv_objection'),
          eq(staffTasks.sourceId, where.id),
          eq(staffTasks.status, 'open')
        )
      );
    await closeForSource(
      tx,
      { dedupeKeys: gone.flatMap((t) => (t.key ? [t.key] : [])) },
      { actorId: null, reason: 'No longer needed' },
      'cancelled'
    );
  });
}
