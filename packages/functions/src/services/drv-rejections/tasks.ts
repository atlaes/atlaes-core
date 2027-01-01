/**
 * Alarms of a rejection (launch handover v1.2 ch. 06): which letters may be
 * one, and the staff tasks "possible rejection" and "objection deadline".
 * Shown in the platform only, never mailed. The tasks follow the record
 * (services/drv-rejections/index.ts); the daily staff-task check compares
 * them again, so a deadline becomes urgent without anybody opening it.
 *
 * GPR only, and only for letters that came in after migration 0107.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  drvRejectionEvents,
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  DEADLINE_ALERT_DAYS,
  deadlineAlert,
  isUrgent,
  type DeadlineAlert,
} from '../../utils/rejections';
import { whenTableExists } from '../../utils/missing-table';
import { hasRejectionWording } from '../law-firm-letters/extract';
import {
  addDaysIso,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import { WATCHED, withdrawnOn } from '../objections/withdrawn';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  lockTask,
  openForSource,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';

export const rejectionReviewKey = (id: string) => `rejection_review:${id}`;
export const objectionDeadlineKey = (id: string) => `objection_deadline:${id}`;

const SYSTEM = { actorId: null, reason: 'Checked again' };
/** Set by the platform; the row comes back when the letter does. */
export const OTHER_SERVICE = 'Filed to a claim of another service';

type LetterRow = typeof lawFirmLetters.$inferSelect;
type By = { actorId: string | null; reason: string };

export async function logEvent(
  tx: Executor,
  rejectionId: string,
  action: string,
  actorId: string | null,
  details: Record<string, unknown> | null = null
): Promise<void> {
  await tx
    .insert(drvRejectionEvents)
    .values({ rejectionId, action, actorId, details });
}

export async function lockRejection(
  tx: Executor,
  where: { id: string } | { letterId: string }
): Promise<DrvRejectionRow | null> {
  const [row] = await tx
    .select()
    .from(drvRejections)
    .where(
      'id' in where
        ? eq(drvRejections.id, where.id)
        : eq(drvRejections.letterId, where.letterId)
    )
    .for('update')
    .limit(1);
  return row ?? null;
}

async function isOtherService(tx: Executor, claimId: string | null) {
  if (!claimId) return false;
  const [claim] = await tx
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return !!claim && resolveCaseType(claim) !== 'drv_refund';
}

/** Letters from before the feature are recorded by hand only. */
async function arrivedSinceStart(tx: Executor, l: LetterRow) {
  const [start] = await tx
    .select({ at: auditLogs.createdAt })
    .from(auditLogs)
    .where(eq(auditLogs.action, 'drv_rejections_started'))
    .orderBy(auditLogs.createdAt)
    .limit(1);
  return !!start?.at && l.createdAt >= start.at;
}

const mayBeRejection = (l: LetterRow) =>
  (l.status === 'needs_review' || l.nextStepStatus === 'pending') &&
  (l.letterType === 'rejection' || hasRejectionWording(l.ocrText ?? ''));

/** The claim of the letter, or the one it was handed in for. */
export const claimOfLetter = (l: Pick<LetterRow, 'claimId' | 'knownClaimId'>) =>
  l.claimId ?? l.knownClaimId;

/** After every event of a letter: read, filed, moved, handled. */
export async function syncRejectionOfLetter(
  exec: Executor,
  letterId: string,
  by: By = SYSTEM
): Promise<void> {
  return guarded(exec, 'rejection of a letter', { letterId }, async (tx) => {
    const [l]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .limit(1);
    if (!l) return;
    const claimId = claimOfLetter(l);
    let row = await lockRejection(tx, { letterId });
    if (!row && !mayBeRejection(l)) return;
    const other = await isOtherService(tx, claimId);
    if (!row) {
      if (other || !(await arrivedSinceStart(tx, l))) return;
      [row] = await tx
        .insert(drvRejections)
        .values({
          letterId,
          documentId: l.documentId,
          claimId,
          state: 'possible',
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return;
      await logEvent(tx, row.id, 'found', null, { letterType: l.letterType });
    } else {
      const set: Partial<typeof drvRejections.$inferInsert> = {};
      if (row.claimId !== claimId) {
        set.claimId = claimId;
        // On another claim it is no copy of that decision: check it again.
        if (row.duplicateOf)
          Object.assign(set, {
            state: 'possible',
            dismissedReason: null,
            duplicateOf: null,
          });
      }
      if (other && row.state === 'possible')
        Object.assign(set, {
          state: 'dismissed',
          dismissedReason: OTHER_SERVICE,
        });
      if (
        !other &&
        row.state === 'dismissed' &&
        row.dismissedReason === OTHER_SERVICE
      )
        Object.assign(set, { state: 'possible', dismissedReason: null });
      if (Object.keys(set).length) {
        [row] = await tx
          .update(drvRejections)
          .set({
            ...set,
            version: sql`${drvRejections.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(drvRejections.id, row.id))
          .returning();
        await logEvent(tx, row!.id, 'letter_moved', by.actorId, { ...set });
      }
    }
    await syncRejectionTasks(tx, row!, by);
  });
}

const DEADLINE_TEXT: Record<
  Exclude<DeadlineAlert, 'closed'>,
  { title: string; detail: string }
> = {
  unverified: {
    title: 'DRV rejection: verify the objection deadline',
    detail:
      'Nobody has entered the verified objection deadline yet. Check the letter and enter it now.',
  },
  near: {
    title: 'DRV rejection: objection deadline is near',
    detail: `The objection deadline is within ${DEADLINE_ALERT_DAYS} days. Decide on it now.`,
  },
  passed: {
    title: 'DRV rejection: objection deadline has passed',
    detail: 'The objection deadline has passed without a decision.',
  },
  monitoring: {
    title: 'DRV rejection: decide on the objection deadline',
    detail: 'Decide before the objection deadline.',
  },
};

/** The day a deadline is worked on: 14 days before, once it is known. */
function deadlineDue(row: DrvRejectionRow): IsoDate {
  if (!row.objectionDeadline || !row.deadlineVerifiedAt)
    return todayBerlin(row.createdAt);
  const known = todayBerlin(row.deadlineVerifiedAt);
  const early = addDaysIso(row.objectionDeadline, -DEADLINE_ALERT_DAYS);
  return early > known ? early : known;
}

/** Both tasks as the record says; safe to repeat. */
export async function syncRejectionTasks(
  tx: Executor,
  row: DrvRejectionRow,
  by: By
): Promise<void> {
  const source = { type: 'drv_rejection' as const, id: row.id };
  if (row.state === 'possible')
    await openForSource(tx, {
      type: 'rejection_review',
      dedupeKey: rejectionReviewKey(row.id),
      source,
      claimId: row.claimId,
      title: 'Possible DRV rejection: check it today',
      detail:
        'A letter reads like a rejection. Record the rejection, or say that it is none.',
      priority: 'urgent',
      sourceUrgent: true,
      receivedAt: row.createdAt,
      rule: 'rejection_wording',
      actorId: by.actorId,
      reopenReason: by.reason,
    });
  else
    await closeForSource(
      tx,
      { dedupeKeys: [rejectionReviewKey(row.id)] },
      by,
      row.state === 'recorded' ? 'done' : 'cancelled'
    );

  const key = objectionDeadlineKey(row.id);
  const withdrawn = (await withdrawnOn([row.id], tx)).get(row.id) ?? null;
  const alert = deadlineAlert(row, todayBerlin(), withdrawn);
  if (alert === 'closed') {
    await closeForSource(
      tx,
      { dedupeKeys: [key] },
      by,
      row.state === 'dismissed' ? 'cancelled' : 'done'
    );
    return;
  }
  // From now on like a new withdrawal (objections/withdrawn.ts).
  if (
    withdrawn &&
    !withdrawn.watched &&
    row.disposition === 'objection_submitted'
  )
    await logEvent(tx, row.id, 'deadline_watched', by.actorId, WATCHED);
  const urgent = isUrgent(alert);
  const hardDeadline = row.deadlineVerifiedAt ? row.objectionDeadline : null;
  await openForSource(tx, {
    type: 'objection_deadline',
    dedupeKey: key,
    source,
    claimId: row.claimId,
    ...DEADLINE_TEXT[alert],
    priority: urgent ? 'urgent' : 'normal',
    sourceUrgent: urgent,
    receivedAt: row.createdAt,
    dueDate: deadlineDue(row),
    moveDueDate: true,
    hardDeadline,
    notAfterDeadline: true,
    rule: 'objection_deadline',
    actorId: by.actorId,
    reopenReason: by.reason,
  });
  const [open] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, key))
    .limit(1);
  const task = open ? await lockTask(tx, open.id) : null;
  if (!task) return;
  await updateFacts(
    tx,
    task,
    by.actorId,
    {
      sourceUrgent: urgent,
      // Staff cannot turn an urgent deadline down; what they raised stays.
      ...(urgent || task.sourceUrgent
        ? { priority: urgent ? ('urgent' as const) : ('normal' as const) }
        : {}),
      // A corrected record also takes the old date away.
      hardDeadline,
    },
    DEADLINE_TEXT[alert].detail
  );
}

/** The daily check of one open task. */
export async function refreshRejection(
  exec: Executor,
  id: string
): Promise<void> {
  return guarded(exec, 'rejection', { id }, async (tx) => {
    const row = await lockRejection(tx, { id });
    if (row) return syncRejectionTasks(tx, row, SYSTEM);
    await closeForSource(
      tx,
      { dedupeKeys: [rejectionReviewKey(id), objectionDeadlineKey(id)] },
      { actorId: null, reason: 'No longer needed' },
      'cancelled'
    );
  });
}

/**
 * The daily check for lost alarms: a record nobody has decided on, whose
 * task is gone or closed, gets it back. The key is unique, so there are
 * never two. Returns how many were missing.
 */
export async function rebuildRejectionTasks(): Promise<number> {
  const rows = await whenTableExists<DrvRejectionRow[]>(
    () =>
      db
        .select()
        .from(drvRejections)
        .where(inArray(drvRejections.state, ['possible', 'recorded'])),
    []
  );
  const today = todayBerlin();
  const withdrawn = await withdrawnOn(rows.map((r) => r.id));
  const wanted = rows.flatMap((r) => [
    ...(r.state === 'possible' ? [[rejectionReviewKey(r.id), r.id]] : []),
    ...(deadlineAlert(r, today, withdrawn.get(r.id)) !== 'closed'
      ? [[objectionDeadlineKey(r.id), r.id]]
      : []),
  ]);
  if (!wanted.length) return 0;
  const open: { key: string | null }[] = await db
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        inArray(
          staffTasks.dedupeKey,
          wanted.map(([key]) => key)
        )
      )
    );
  const there = new Set(open.map((t) => t.key));
  const missing = wanted.filter(([key]) => !there.has(key));
  for (const id of new Set(missing.map(([, id]) => id)))
    await refreshRejection(db, id);
  return missing.length;
}
