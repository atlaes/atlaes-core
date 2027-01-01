/**
 * E-mails to clients that are still "sending" long after they were started:
 * the server stopped in between. Nobody knows whether the client got them,
 * so they are never sent again by themselves; staff check each one.
 *
 * One task per e-mail, but never more than STUCK_TASKS_PER_RUN at a time:
 * the next ones open as the earlier ones are closed. What waits for that is
 * in one task for a manager, with the number and the page of all of them.
 */

import { and, count, desc, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { todayBerlin } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';

/** Sending takes seconds; after this nothing is on its way any more. */
export const STUCK_EMAIL_MS = 60 * 60_000;
export const STUCK_TASKS_PER_RUN = 20;
/** The page shows this many; the number above it is of all. */
const LISTED = 500;
const BACKLOG_KEY = 'email_backlog';

export interface StuckEmail {
  claim: typeof claimsTable.$inferSelect;
  key: string;
  releaseId: string | null;
  detail: string;
}

const taskOfLog = sql`${payoutTasks.dedupeKey} = 'email_stuck:' || ${payoutEmailLog.id}::text`;
const isStuck = (now: Date) =>
  and(
    eq(payoutEmailLog.status, 'sending'),
    ne(payoutEmailLog.template, 'mark'),
    lt(payoutEmailLog.createdAt, new Date(now.getTime() - STUCK_EMAIL_MS))
  );

/** Those that get their own task now, the latest first. */
export async function stuckEmails(now: Date): Promise<StuckEmail[]> {
  const [{ open }] = await db
    .select({ open: count() })
    .from(payoutTasks)
    .where(
      and(eq(payoutTasks.kind, 'email_stuck'), eq(payoutTasks.status, 'open'))
    );
  const room = STUCK_TASKS_PER_RUN - Number(open);
  if (room <= 0) return [];
  const rows: {
    log: typeof payoutEmailLog.$inferSelect;
    claim: typeof claimsTable.$inferSelect;
  }[] = await db
    .select({ log: payoutEmailLog, claim: claimsTable })
    .from(payoutEmailLog)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutEmailLog.claimId))
    .leftJoin(payoutTasks, taskOfLog)
    .where(and(isStuck(now), isNull(payoutTasks.id)))
    .orderBy(desc(payoutEmailLog.createdAt), desc(payoutEmailLog.id))
    .limit(room);
  return rows.map(({ log, claim }) => ({
    claim,
    key: `email_stuck:${log.id}`,
    releaseId: log.releaseId,
    detail: `The payout e-mail ${log.template} of ${todayBerlin(log.createdAt)} was started but never confirmed as sent. The client may not have it, and the platform does not send it again. Check whether the client knows, write to the client yourself if needed, then close this task.`,
  }));
}

/** Opens, updates or closes the one task for those without their own. */
export function syncStuckBacklog(
  exec: Executor = db,
  now: Date = new Date()
): Promise<void> {
  return guarded(exec, 'stuck payout e-mails', {}, async (tx) => {
    const [{ waiting }] = await tx
      .select({ waiting: count() })
      .from(payoutEmailLog)
      .leftJoin(payoutTasks, taskOfLog)
      .where(and(isStuck(now), isNull(payoutTasks.id)));
    if (!Number(waiting)) {
      await closeForSource(
        tx,
        { dedupeKeys: [BACKLOG_KEY] },
        { actorId: null, reason: 'Every e-mail has its own task now' }
      );
      return;
    }
    await openForSource(tx, {
      type: 'email_backlog',
      dedupeKey: BACKLOG_KEY,
      source: { type: 'email_backlog', id: 'all' },
      claimId: null,
      detail: `${waiting} more payout e-mails were started but never confirmed as sent. They have no task of their own yet: at most ${STUCK_TASKS_PER_RUN} are open at a time, and the next ones open once a day as those are closed. The platform sends none of them again. The page shows all of them.`,
      receivedAt: now,
      rule: 'email_backlog',
      reopenReason: 'More e-mails without confirmation',
    });
  });
}

export interface StuckEmailRow {
  id: string;
  claimId: string;
  client: string | null;
  template: string;
  startedAt: string;
  /** False: waits until one of the open tasks is closed. */
  hasTask: boolean;
}

/** All that nobody has checked. Reads only. */
export async function listStuckEmails(
  now: Date = new Date()
): Promise<{ total: number; items: StuckEmailRow[] }> {
  const unchecked = and(
    isStuck(now),
    or(isNull(payoutTasks.id), eq(payoutTasks.status, 'open'))
  );
  const [{ total }] = await db
    .select({ total: count() })
    .from(payoutEmailLog)
    .leftJoin(payoutTasks, taskOfLog)
    .where(unchecked);
  const rows = await db
    .select({
      id: payoutEmailLog.id,
      claimId: payoutEmailLog.claimId,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      template: payoutEmailLog.template,
      createdAt: payoutEmailLog.createdAt,
      taskId: payoutTasks.id,
    })
    .from(payoutEmailLog)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutEmailLog.claimId))
    .leftJoin(payoutTasks, taskOfLog)
    .where(unchecked)
    .orderBy(desc(payoutEmailLog.createdAt), desc(payoutEmailLog.id))
    .limit(LISTED);
  return {
    total: Number(total),
    items: rows.map((r) => ({
      id: r.id,
      claimId: r.claimId,
      client: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
      template: r.template,
      startedAt: r.createdAt.toISOString(),
      hasTask: !!r.taskId,
    })),
  };
}
