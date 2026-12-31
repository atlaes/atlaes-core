/**
 * The notice to a client before an inactive account is deleted (handover
 * v1.2 ch. 03). Off until a manager sets a start date. One e-mail per
 * approved item, never repeated; a problem goes to a person as a staff task.
 *
 * Nobody is told about a deletion that will not happen: nothing is sent
 * while live deletion is off, and every rule is checked again right before.
 * Bounces are not reported back by the mail service: staff record a returned
 * e-mail by hand.
 */

import { and, asc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  accountSignIns,
  retentionBatchItems,
  retentionBatches,
  type RetentionBatchItemRow,
  type RetentionBatchRow,
} from '../../drizzle/schema/privacy';
import {
  retentionNotices,
  type NoticeProblem,
  type NoticeState,
  type RetentionNoticeRow,
} from '../../drizzle/schema/retention-deletion';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { logger } from '../../utils/logger';
import { deletionProblems } from '../../utils/retention-delete-rules';
import { taskDueDate, type TaskViewer } from '../../utils/staff-tasks';
import {
  deletionNoticeMail,
  type LastAccess,
} from '../client-mails/deletion-notice';
import { sendGprMail, type GprMail } from '../client-mails/gpr-mail';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { OpsSettingsService } from '../ops-settings';
import {
  addDaysIso,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
} from '../staff-tasks/store';
import { deletionOn, noticesStartOn } from './deletion-settings';
import type { Tx } from './erase';
import { errorName } from './erase-files';
import { PrivacyPeriodsService } from './periods';
import { loadCandidates } from './retention-candidates';

/** Each one reads all rules again; the rest goes out the next day. */
export const NOTICES_PER_RUN = 50;
/** Still "sending" after this: the job was cut off. */
const STUCK_MS = 60 * 60 * 1000;

const taskKey = (noticeId: string) => `deletion_notice:${noticeId}`;
const PROBLEM_TEXT: Record<NoticeProblem, string> = {
  not_sent: 'The e-mail could not be sent.',
  returned: 'The e-mail came back.',
  no_mail:
    'No automatic e-mail may go to this person because of a privacy request.',
  unknown: 'It is not known whether the e-mail was sent.',
};

async function openTask(
  tx: Tx,
  notice: Pick<RetentionNoticeRow, 'id' | 'itemId'>,
  problem: NoticeProblem,
  today: IsoDate
) {
  const [item] = await tx
    .select({ batchId: retentionBatchItems.batchId })
    .from(retentionBatchItems)
    .where(eq(retentionBatchItems.id, notice.itemId));
  await addTask(
    tx,
    item.batchId,
    {
      title: 'A deletion notice did not reach the client',
      detail: `${PROBLEM_TEXT[problem]} The account is not deleted. Open the run and decide: tell the client another way, or keep the account.`,
      dedupeKey: taskKey(notice.id),
    },
    today
  );
}

async function addTask(
  tx: Tx,
  batchId: string,
  task: { title: string; detail: string; dedupeKey: string },
  today: IsoDate
) {
  const { owners, closures } = await OpsSettingsService.forStaffTasks(tx);
  await insertTask(tx, {
    ...task,
    claimId: null,
    type: 'retention_review',
    ownerId: await eligibleOwner(
      tx,
      'retention_review',
      owners.retention_review
    ),
    dueDate: taskDueDate('retention_review', today, closures),
    source: { type: 'retention_batch', id: batchId },
    createdBy: null,
    rule: 'deletion_notice',
  });
}

const isoDay = (d: Date): IsoDate => todayBerlin(d);

async function lastAccess(tx: Tx, userId: string): Promise<LastAccess | null> {
  const [s] = await tx
    .select()
    .from(accountSignIns)
    .where(eq(accountSignIns.userId, userId));
  if (!s) return null;
  const seen = [s.lastSignInAt, s.lastSessionAt]
    .filter((d): d is Date => !!d)
    .map(isoDay)
    .sort();
  return seen.length
    ? { on: seen[seen.length - 1], known: true }
    : { on: isoDay(s.recordedSince), known: false };
}

type Prepared =
  | null
  | { noticeId: string; problem: NoticeProblem }
  | { noticeId: string; to: string; mail: GprMail };

/** Null: not this one, not now. The row is written before the e-mail. */
async function prepareNotice(
  itemId: string,
  today: IsoDate
): Promise<Prepared> {
  return db.transaction(async (tx: Tx): Promise<Prepared> => {
    if (!(await deletionOn(tx, 'retention'))) return null;
    const period = await PrivacyPeriodsService.one('deletion_notice', tx);
    if (!period.confirmed) return null;
    const [item]: RetentionBatchItemRow[] = await tx
      .select()
      .from(retentionBatchItems)
      .where(eq(retentionBatchItems.id, itemId))
      .for('update');
    if (item?.state !== 'approved' || item.class !== 'account_data')
      return null;
    const [batch]: RetentionBatchRow[] = await tx
      .select()
      .from(retentionBatches)
      .where(eq(retentionBatches.id, item.batchId));
    if (batch?.status !== 'approved') return null;
    const reasons = deletionProblems(
      { key: item.itemKey, class: 'account_data', records: item.records },
      batch.rules.account_data,
      await PrivacyPeriodsService.retention(tx),
      await loadCandidates(tx),
      today
    );
    if (reasons.length) return null;
    const [person] = await tx
      .select({ email: users.email, firstName: profiles.firstName })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(users.id, item.subjectId));
    const last = await lastAccess(tx, item.subjectId);
    if (!person || !last) return null;
    const stopped = await hasPrivacyStop({
      userId: item.subjectId,
      claimId: null,
      email: person.email,
    });
    const deleteOn = addDaysIso(today, period.amount);
    const [notice] = await tx
      .insert(retentionNotices)
      .values({
        itemId,
        userId: item.subjectId,
        ...(stopped
          ? { state: 'problem' as const, problem: 'no_mail' as const }
          : { state: 'sending' as const, deleteOn }),
      })
      .onConflictDoNothing({ target: retentionNotices.itemId })
      .returning();
    if (!notice) return null;
    if (stopped) {
      await openTask(tx, notice, 'no_mail', today);
      return { noticeId: notice.id, problem: 'no_mail' };
    }
    return {
      noticeId: notice.id,
      to: person.email,
      mail: deletionNoticeMail({
        firstName: person.firstName,
        last,
        today,
        deleteOn,
      }),
    };
  });
}

/** From `from` to a problem, with one task. False: it was not in `from`. */
async function markProblem(
  noticeId: string,
  from: NoticeState,
  problem: NoticeProblem,
  today: IsoDate,
  actor: TaskViewer | null = null
): Promise<boolean> {
  return db.transaction(async (tx: Tx) => {
    const [notice] = await tx
      .update(retentionNotices)
      .set({ state: 'problem', problem })
      .where(
        and(eq(retentionNotices.id, noticeId), eq(retentionNotices.state, from))
      )
      .returning();
    if (!notice) return false;
    await openTask(tx, notice, problem, today);
    if (actor)
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'deletion_notice_returned',
        resource: 'retention_notice',
        resourceId: noticeId,
        details: {},
      });
    return true;
  });
}

export interface NoticeView {
  id: string;
  userId: string;
  name: string | null;
  state: NoticeState;
  problem: NoticeProblem | null;
  sentAt: string | null;
  deleteOn: IsoDate | null;
  handled: { at: string; by: TaskPerson | null; note: string } | null;
}

export class DeletionNoticeService {
  static async runDaily(today: IsoDate = todayBerlin()): Promise<{
    noticesOn: boolean;
    noticesSent: number;
    noticesFailed: number;
  }> {
    const result = { noticesOn: false, noticesSent: 0, noticesFailed: 0 };
    const start = await noticesStartOn();
    const stuck: { id: string }[] = await db
      .select({ id: retentionNotices.id })
      .from(retentionNotices)
      .where(
        and(
          eq(retentionNotices.state, 'sending'),
          lt(retentionNotices.createdAt, new Date(Date.now() - STUCK_MS))
        )
      );
    for (const { id } of stuck)
      if (await markProblem(id, 'sending', 'unknown', today))
        result.noticesFailed += 1;
    if (!start || today < start) return result;
    if (!(await db.transaction((tx: Tx) => deletionOn(tx, 'retention'))))
      return result;
    result.noticesOn = true;
    await this.remind(today);
    for (const id of await this.waiting(today)) {
      if (result.noticesSent + result.noticesFailed >= NOTICES_PER_RUN) break;
      const outcome = await this.send(id, today);
      if (outcome === 'sent') result.noticesSent += 1;
      if (outcome === 'problem') result.noticesFailed += 1;
    }
    return result;
  }

  /** Approved accounts without a notice that are still due. */
  private static async waiting(today: IsoDate): Promise<string[]> {
    const rows: { item: RetentionBatchItemRow; batch: RetentionBatchRow }[] =
      await db
        .select({ item: retentionBatchItems, batch: retentionBatches })
        .from(retentionBatchItems)
        .innerJoin(
          retentionBatches,
          eq(retentionBatches.id, retentionBatchItems.batchId)
        )
        .where(
          and(
            eq(retentionBatches.status, 'approved'),
            eq(retentionBatchItems.state, 'approved'),
            eq(retentionBatchItems.class, 'account_data'),
            sql`not exists (select 1 from shared.retention_notices n where n.item_id = ${retentionBatchItems.id})`,
            sql`exists (select 1 from shared.users u where u.id = ${retentionBatchItems.subjectId})`
          )
        )
        .orderBy(asc(retentionBatchItems.id));
    if (!rows.length) return [];
    const [periods, candidates] = await db.transaction(async (tx: Tx) => [
      await PrivacyPeriodsService.retention(tx),
      await loadCandidates(tx),
    ]);
    return rows
      .filter(
        ({ item, batch }) =>
          !deletionProblems(
            { key: item.itemKey, class: 'account_data', records: item.records },
            batch.rules.account_data,
            periods,
            candidates,
            today
          ).length
      )
      .map(({ item }) => item.id);
  }

  /** The day named to a client has come: a manager deletes, no job does. */
  private static async remind(today: IsoDate): Promise<void> {
    const due: { batchId: string; deleteOn: IsoDate | null }[] = await db
      .selectDistinct({
        batchId: retentionBatchItems.batchId,
        deleteOn: retentionNotices.deleteOn,
      })
      .from(retentionNotices)
      .innerJoin(
        retentionBatchItems,
        eq(retentionBatchItems.id, retentionNotices.itemId)
      )
      .leftJoin(
        accountSignIns,
        eq(accountSignIns.userId, retentionNotices.userId)
      )
      .where(
        and(
          inArray(retentionNotices.state, ['sent', 'informed']),
          lte(retentionNotices.deleteOn, today),
          sql`coalesce(greatest(${accountSignIns.lastSignInAt}, ${accountSignIns.lastSessionAt}), '-infinity') < ${retentionNotices.createdAt}`
        )
      );
    for (const { batchId, deleteOn } of due)
      await db.transaction((tx: Tx) =>
        addTask(
          tx,
          batchId,
          {
            title: 'Inactive accounts can be deleted now',
            detail:
              'The day named to the clients has come. Nothing is deleted by itself: open the run and start the deletion. Who logged in again is skipped.',
            dedupeKey: `deletion_due:${batchId}:${deleteOn}`,
          },
          today
        )
      );
  }

  private static async send(
    itemId: string,
    today: IsoDate
  ): Promise<'sent' | 'problem' | null> {
    const prepared = await prepareNotice(itemId, today);
    if (!prepared) return null;
    if ('problem' in prepared) return 'problem';
    const { noticeId } = prepared;
    let sent = false;
    try {
      sent = await sendGprMail(prepared.to, prepared.mail);
    } catch (error) {
      logger.error('Deletion notice not sent', {
        noticeId,
        error: errorName(error),
      });
    }
    if (!sent) {
      await markProblem(noticeId, 'sending', 'not_sent', today);
      return 'problem';
    }
    await db
      .update(retentionNotices)
      .set({ state: 'sent', sentAt: new Date() })
      .where(
        and(
          eq(retentionNotices.id, noticeId),
          eq(retentionNotices.state, 'sending')
        )
      );
    return 'sent';
  }

  static async list(batchId: string): Promise<NoticeView[]> {
    const rows = await db
      .select({
        n: retentionNotices,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(retentionNotices)
      .innerJoin(
        retentionBatchItems,
        eq(retentionBatchItems.id, retentionNotices.itemId)
      )
      .leftJoin(profiles, eq(profiles.userId, retentionNotices.userId))
      .where(eq(retentionBatchItems.batchId, batchId))
      .orderBy(asc(retentionNotices.createdAt), asc(retentionNotices.id));
    const who = await people(
      rows.map((r: { n: RetentionNoticeRow }) => r.n.handledBy)
    );
    return rows.map(
      ({
        n,
        firstName,
        lastName,
      }: {
        n: RetentionNoticeRow;
        firstName: string | null;
        lastName: string | null;
      }): NoticeView => ({
        id: n.id,
        userId: n.userId,
        name: [firstName, lastName].filter(Boolean).join(' ') || null,
        state: n.state,
        problem: n.problem,
        sentAt: n.sentAt?.toISOString() ?? null,
        deleteOn: n.deleteOn,
        handled: n.handledAt && {
          at: n.handledAt.toISOString(),
          by: (n.handledBy && who.get(n.handledBy)) || null,
          note: n.note ?? '',
        },
      })
    );
  }

  /** The e-mail came back: a person decides. */
  static async returned(
    id: string,
    actor: TaskViewer,
    today: IsoDate = todayBerlin()
  ): Promise<void> {
    if (!(await markProblem(id, 'sent', 'returned', today, actor)))
      throw new StaffTaskError(
        'Only a notice that was sent can come back. Reload the page.',
        409,
        'state'
      );
  }

  /** What a person decided about a notice that did not arrive. */
  static async resolve(
    id: string,
    input: { decision: 'informed' | 'kept'; note: string },
    actor: TaskViewer,
    today: IsoDate = todayBerlin()
  ): Promise<void> {
    const note = input.note.trim();
    if (!note)
      throw new StaffTaskError(
        'Say how the client was told, or why it is kept',
        400
      );
    const period = await PrivacyPeriodsService.one('deletion_notice');
    await db.transaction(async (tx: Tx) => {
      const [notice] = await tx
        .update(retentionNotices)
        .set({
          state: input.decision,
          // The client gets the whole period from today.
          deleteOn:
            input.decision === 'informed'
              ? addDaysIso(today, period.amount)
              : null,
          handledBy: actor.id,
          handledAt: new Date(),
          note,
        })
        .where(
          and(
            eq(retentionNotices.id, id),
            eq(retentionNotices.state, 'problem')
          )
        )
        .returning();
      if (!notice)
        throw new StaffTaskError(
          'Only a notice with a problem can be decided. Reload the page.',
          409,
          'state'
        );
      await closeForSource(
        tx,
        { dedupeKeys: [taskKey(id)] },
        { actorId: actor.id, reason: `Deletion notice: ${input.decision}` }
      );
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: `deletion_notice_${input.decision}`,
        resource: 'retention_notice',
        resourceId: id,
        details: {},
      });
    });
  }
}
