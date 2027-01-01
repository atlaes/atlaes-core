/**
 * The staff task for a message about a rejection or an objection that the
 * hold of a contract withdrawal stops (../client-updates/withdrawal-hold.ts).
 * The client may have a legal deadline, so a person has to decide.
 *
 *   held_message:<withdrawal>:<rejection>:<kind of message>
 *
 * One per message and withdrawal. It closes when the hold ends, the message
 * was sent or is no longer due. Done by hand, it stays done. Meanwhile the
 * task "check and send" of an objection is closed (../objections/tasks.ts). Shown in the
 * platform only, never mailed.
 */

import { and, eq, inArray, isNotNull, isNull, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import { contractWithdrawals } from '../../drizzle/schema/claims';
import {
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionMessageRow,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { taskDayOnOrBefore, taskDueDate } from '../../utils/staff-tasks';
import { claimCase } from '../client-updates/case-columns';
import { formatLongDate } from '../client-updates/schedule';
import { updatesHeld } from '../client-updates/withdrawal-hold';
import { lockClaim } from '../client-requests/store';
import { answeredRejections } from '../filings';
import {
  endedObjections,
  isObjectionKind,
  isPending,
  objectionOf,
  untrueReason,
} from '../objections/state';
import { syncHeldUpdateTasks } from '../objections/tasks';
import { clientServiceOwner } from '../office-calls/client-proposal';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import {
  insertTask,
  lockTask,
  setClosed,
  setReopened,
  updateFacts,
} from '../staff-tasks/store';
import {
  MESSAGE_TEXTS,
  kindFits,
  messageKind,
  type MessageKind,
} from './texts';

const PREFIX = 'held_message:';
const keyOf = (withdrawalId: string, rejectionId: string, kind: string) =>
  `${PREFIX}${withdrawalId}:${rejectionId}:${kind}`;

const ENDED = 'The withdrawal no longer holds the message';
const SENT = 'The message was sent';
const NOT_DUE = 'The message is no longer due';
/** Closed by the platform for a reason that can pass. */
const MAY_RETURN: (string | null)[] = [ENDED, NOT_DUE];

interface Standing {
  r: DrvRejectionRow;
  /** The message that waits now; null: none. */
  waits: MessageKind | null;
  /** Whether a message of this kind would still be true and wanted. */
  fits: (kind: string) => boolean;
  messages: DrvRejectionMessageRow[];
}

async function standingOf(r: DrvRejectionRow): Promise<Standing> {
  const messages: DrvRejectionMessageRow[] = await db
    .select()
    .from(drvRejectionMessages)
    .where(
      and(
        eq(drvRejectionMessages.rejectionId, r.id),
        inArray(drvRejectionMessages.status, ['draft', 'sending', 'sent'])
      )
    );
  const fitting = messageKind({
    reason: r.reason!,
    nextAction: r.nextAction!,
    disposition: (await endedObjections([r.id])).size ? null : r.disposition,
  });
  const untrue = !!(await untrueReason(r, fitting));
  const fits = (kind: string) => !untrue && kindFits(kind, fitting);
  const draft = messages.find((m) => m.status !== 'sent' && fits(m.kind));
  let waits: MessageKind | null = null;
  if (draft) waits = draft.kind as MessageKind;
  else if (!isObjectionKind(fitting))
    waits = messages.some((m) => m.status === 'sent' && m.kind === fitting)
      ? null
      : fitting;
  else if (isPending(await objectionOf(r.id), r)) {
    // Loaded on use: that file imports the messages, which import this one.
    const { ObjectionsService } = await import('../objections');
    waits = await ObjectionsService.dueUpdate(r);
  }
  return { r, waits, fits, messages };
}

const deadlineOf = (r: DrvRejectionRow, kind: string): IsoDate | null =>
  !isObjectionKind(kind) && r.deadlineVerifiedAt ? r.objectionDeadline : null;

function detailOf(r: DrvRejectionRow, kind: MessageKind, today: IsoDate) {
  const deadline = deadlineOf(r, kind);
  return [
    `The client withdrew from the contract, and nobody has decided on the withdrawal yet. Until then this message to the client is on hold: “${MESSAGE_TEXTS[kind].label}”.`,
    isObjectionKind(kind)
      ? 'The objection is filed, so no objection deadline of the client runs.'
      : !deadline
        ? 'No verified objection deadline is recorded. Check the letter: the client may have a deadline.'
        : deadline < today
          ? `The objection deadline was ${formatLongDate(deadline)} and has passed.`
          : `The objection deadline is ${formatLongDate(deadline)}.`,
    'A person has to decide: a manager settles the withdrawal on the claim page, or you write to the client by hand.',
    'The task closes by itself when the hold ends or the message is sent. If you wrote to the client by hand, mark it as done.',
  ].join('\n');
}

/**
 * Brings the tasks of one claim in line; safe to repeat. Call it after the
 * commit. A problem is logged and never stops the work it follows.
 */
export async function syncHeldMessages(
  claimId: string,
  actorId: string | null,
  /** A message staff tried to write just now, also when none was due. */
  tried?: { rejectionId: string; kind: MessageKind }
): Promise<void> {
  try {
    await sync(claimId, actorId, tried);
    await syncHeldUpdateTasks(claimId, actorId);
  } catch (error) {
    logger.error('Task for a held message not updated', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

async function sync(
  claimId: string,
  actorId: string | null,
  tried?: { rejectionId: string; kind: MessageKind }
): Promise<void> {
  const openTasks = (exec: any): Promise<StaffTaskRow[]> =>
    exec
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          eq(staffTasks.status, 'open'),
          like(staffTasks.dedupeKey, `${PREFIX}%`)
        )
      );
  const before = await updatesHeld(claimId);
  if (!before && !(await openTasks(db)).length) return;
  const answered = await answeredRejections([claimId]);
  const recorded: DrvRejectionRow[] = before
    ? await db
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded')
          )
        )
    : [];
  const standing: Standing[] = [];
  for (const r of recorded)
    if (!answered.has(r.id)) standing.push(await standingOf(r));
  const today = todayBerlin();

  await db.transaction(async (tx: any) => {
    // Recording "not effective" locks the claim too: this sees the result.
    await lockClaim(tx, claimId);
    const [withdrawal] = (await updatesHeld(claimId, tx))
      ? await tx
          .select({ id: contractWithdrawals.id })
          .from(contractWithdrawals)
          .where(
            and(
              eq(contractWithdrawals.claimId, claimId),
              isNull(contractWithdrawals.notEffectiveAt)
            )
          )
      : [];
    const known = (key: string | null) => {
      const [, id, rejectionId, kind] = (key ?? '').split(':');
      const s = standing.find((x) => x.r.id === rejectionId);
      return withdrawal?.id === id && s
        ? { s, kind: kind as MessageKind }
        : null;
    };
    for (const { id } of await openTasks(tx)) {
      const task = await lockTask(tx, id);
      if (task?.status !== 'open') continue;
      const about = known(task.dedupeKey);
      const sent = about?.s.messages.some(
        (m) =>
          m.kind === about.kind &&
          m.status === 'sent' &&
          // Recorded as sent since; `sentAt` can lie before the hold.
          m.updatedAt >= task.createdAt
      );
      const over = !withdrawal
        ? ENDED
        : sent
          ? SENT
          : about?.s.fits(about.kind)
            ? null
            : NOT_DUE;
      if (over) {
        await setClosed(
          tx,
          task,
          over === NOT_DUE ? 'cancelled' : 'done',
          actorId,
          over
        );
        continue;
      }
      const hardDeadline = deadlineOf(about!.s.r, about!.kind);
      if (hardDeadline !== task.hardDeadline)
        await updateFacts(tx, task, actorId, {
          hardDeadline,
          detail: detailOf(about!.s.r, about!.kind, today),
        });
    }
    if (!withdrawal) return;

    const [row] = await tx
      .select()
      .from(claimCase)
      .where(eq(claimCase.id, claimId));
    const { closures } = await OpsSettingsService.forStaffTasks(tx);
    for (const { r, waits, fits } of standing) {
      const kind =
        waits ??
        (tried?.rejectionId === r.id && fits(tried.kind) ? tried.kind : null);
      if (!kind) continue;
      const hardDeadline = deadlineOf(r, kind);
      let dueDate = taskDueDate('customer_update', today, closures, 0);
      if (hardDeadline && dueDate > hardDeadline) {
        const early = taskDayOnOrBefore(hardDeadline, closures);
        dueDate = early > today ? early : today;
      }
      const dedupeKey = keyOf(withdrawal.id, r.id, kind);
      const created = await insertTask(tx, {
        claimId,
        type: 'customer_update',
        title: isObjectionKind(kind)
          ? 'Withdrawal holds the objection update: decide now'
          : 'Withdrawal holds the rejection message: decide now',
        detail: detailOf(r, kind, today),
        priority: 'urgent',
        ownerId: await clientServiceOwner(tx, row, actorId),
        dueDate,
        hardDeadline,
        dedupeKey,
        createdBy: actorId,
        rule: 'withdrawal_holds_message',
      });
      if (created) continue;
      const [there]: StaffTaskRow[] = await tx
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, dedupeKey))
        .for('update');
      if (
        there &&
        there.status !== 'open' &&
        MAY_RETURN.includes(there.closeReason)
      )
        await setReopened(
          tx,
          there,
          actorId,
          'The withdrawal holds the message again',
          { dueDate, receivedAt: new Date() }
        );
    }
  });
}

/** Daily, with the staff-task check: what no event brought in line. */
export async function syncAllHeldMessages(): Promise<number> {
  const held = await whenTableExists<{ id: string | null }[]>(
    () =>
      db
        .selectDistinct({ id: drvRejections.claimId })
        .from(drvRejections)
        .innerJoin(
          contractWithdrawals,
          eq(contractWithdrawals.claimId, drvRejections.claimId)
        )
        .where(
          and(
            eq(drvRejections.state, 'recorded'),
            isNull(contractWithdrawals.notEffectiveAt)
          )
        ),
    []
  );
  const open: { id: string | null }[] = await db
    .selectDistinct({ id: staffTasks.claimId })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        isNotNull(staffTasks.claimId),
        like(staffTasks.dedupeKey, `${PREFIX}%`)
      )
    );
  const claims = new Set([...held, ...open].flatMap((c) => c.id ?? []));
  for (const id of claims) await syncHeldMessages(id, null);
  return claims.size;
}
