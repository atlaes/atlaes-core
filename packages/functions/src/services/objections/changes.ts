/**
 * The objection follows its rejection: "Objection submitted" there starts
 * it, any other choice or "not a rejection" stops it. Called in the
 * transaction that changes the rejection, for nothing that was recorded
 * before (an old objection is started by hand, ./index.ts).
 */

import { and, eq, inArray } from 'drizzle-orm';
import {
  drvObjections,
  type DrvObjectionRow,
} from '../../drizzle/schema/drv-objections';
import {
  drvRejectionMessages,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { logEvent } from '../drv-rejections/tasks';
import { guarded } from '../staff-tasks/guarded';
import type { Executor } from '../staff-tasks/store';
import { objectionOf } from './state';
import { syncObjectionTasks } from './tasks';

type By = { actorId: string | null; reason: string };

/** Drafts of a text that is no longer true; what is being sent stays. */
export async function dropDrafts(
  tx: any,
  rejectionId: string,
  /** Default: whatever the text is about. */
  kinds?: string[]
): Promise<void> {
  await tx
    .update(drvRejectionMessages)
    .set({ status: 'replaced', updatedAt: new Date() })
    .where(
      and(
        eq(drvRejectionMessages.rejectionId, rejectionId),
        eq(drvRejectionMessages.status, 'draft'),
        kinds ? inArray(drvRejectionMessages.kind, kinds) : undefined
      )
    );
}

export const UPDATE_KINDS = ['objection_submitted', 'objection_pending'];

export async function startObjection(
  tx: any,
  r: DrvRejectionRow,
  by: By
): Promise<void> {
  const now = new Date();
  const before = await objectionOf(r.id, tx);
  const fresh: Partial<DrvObjectionRow> = {
    state: 'pending',
    filedOn: r.objectionFiledOn,
    startedAt: now,
    updatedAt: now,
  };
  if (!before)
    await tx
      .insert(drvObjections)
      .values({ rejectionId: r.id, ...fresh } as any);
  else if (before.state === 'preparing' || before.state === 'cancelled')
    await tx
      .update(drvObjections)
      .set({
        ...fresh,
        version: before.version + 1,
        // Filed anew: its six months and its outcome are its own.
        reviewOpenedAt: null,
        reviewDecision: null,
        reviewNote: null,
        reviewedBy: null,
        reviewedAt: null,
        outcome: null,
        outcomeOn: null,
        outcomeNote: null,
        outcomeBy: null,
        outcomeAt: null,
      })
      .where(eq(drvObjections.id, before.id));
  // Pending or finished already: the filing date was corrected.
  else
    await tx
      .update(drvObjections)
      .set({ filedOn: r.objectionFiledOn, updatedAt: now })
      .where(eq(drvObjections.id, before.id));
  // A draft from before says something else, or names the wrong day.
  if (before?.filedOn !== r.objectionFiledOn) await dropDrafts(tx, r.id);
  if (before?.state !== 'pending' && before?.state !== 'resolved')
    await logEvent(tx, r.id, 'objection_started', by.actorId, {
      filedOn: r.objectionFiledOn,
    });
  await syncObjectionTasks(tx, (await objectionOf(r.id, tx))!, r, by);
}

export async function objectionChanged(
  exec: Executor,
  r: DrvRejectionRow,
  /** A choice about the objection was just made. */
  decided: boolean,
  by: By
): Promise<void> {
  return guarded(exec, 'objection', { rejectionId: r.id }, async (tx) => {
    const filed =
      r.state === 'recorded' && r.disposition === 'objection_submitted';
    if (filed) {
      if (decided) await startObjection(tx, r, by);
      return;
    }
    const o = await objectionOf(r.id, tx);
    const over =
      !!o &&
      (o.state === 'pending' ||
        o.state === 'resolved' ||
        (o.state === 'preparing' && r.state === 'dismissed'));
    if (!over) return;
    const [cancelled] = await tx
      .update(drvObjections)
      .set({
        state: 'cancelled',
        version: o.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(drvObjections.id, o.id))
      .returning();
    await dropDrafts(tx, r.id, UPDATE_KINDS);
    await logEvent(tx, r.id, 'objection_cancelled', by.actorId);
    await syncObjectionTasks(tx, cancelled, r, by);
  });
}
