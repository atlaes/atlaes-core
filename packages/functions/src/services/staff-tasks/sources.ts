/**
 * Automatic staff tasks: which event opens which task and when it is done
 * (handover v1.2 ch. 02, "Create the next task from the actual business
 * event"). The record behind a task (check, letter, enquiry, payout alert)
 * stays the only place where the work is done; the task follows it and
 * cannot be closed on its own.
 *
 *   application_review  GPR claim up for the ATLAES check → approved, sent
 *                       back for a correction, or no longer checked
 *   correction_review   client uploaded a requested correction → same
 *   drv_letter          letter uploaded by the firm → handled or dismissed
 *   eligibility_review  free review requested → replied or closed
 *   payout_alert        entry in claims.payout_tasks → done there
 *
 * GPR only. Nothing here creates a task for something that happened before
 * the feature existed. Every hook runs in the event's transaction, in a
 * savepoint: a problem with the task is logged and never stops the event
 * (between a deploy and its migration the table is missing).
 */

import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  claimsTable,
  defaultHandlingRoute,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  lawFirmLetters,
  type LetterType,
} from '../../drizzle/schema/law-firm-letters';
import { leads, type Lead } from '../../drizzle/schema/leads';
import {
  payoutTasks,
  type PayoutTaskRow,
} from '../../drizzle/schema/payout-emails';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { STAFF_TASK_TYPES } from '../../utils/staff-tasks';
import {
  closeForSource,
  lockTask,
  openForSource,
  setClosed,
  setReopened,
  updateFacts,
  type Executor,
} from './store';

const REVIEW_TYPES = ['application_review', 'correction_review'] as const;
const OPEN_CLAIM_STATUSES = ['submitted', 'processing'];
const NOT_NEEDED = 'No longer needed';

export interface By {
  /** Staff member; null for a client, the firm or the system. */
  actorId: string | null;
  reason: string;
}

async function guarded(
  exec: Executor,
  what: string,
  meta: Record<string, unknown>,
  fn: (tx: Executor) => Promise<void>
): Promise<void> {
  try {
    await exec.transaction((tx: any) => fn(tx));
  } catch (error) {
    logger.error(`Staff task not updated: ${what}`, {
      ...meta,
      ...toErrorMeta(error),
    });
  }
}

async function isGprClaim(tx: Executor, claimId: string): Promise<boolean> {
  const [row] = await tx
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return !!row && resolveCaseType(row) === 'drv_refund';
}

/** The ATLAES check of this GPR claim is waiting for staff. */
async function reviewPending(tx: Executor, claimId: string): Promise<boolean> {
  const [row] = await tx
    .select({
      status: claimsTable.status,
      reviewStatus: claimsTable.reviewStatus,
      handlingRoute: claimsTable.handlingRoute,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) return false;
  const caseType = resolveCaseType(row);
  return (
    caseType === 'drv_refund' &&
    row.reviewStatus === 'pending' &&
    OPEN_CLAIM_STATUSES.includes(row.status ?? '') &&
    (row.handlingRoute ?? defaultHandlingRoute(caseType)) === 'law_firm'
  );
}

const letterKey = (id: string) => `drv_letter:${id}`;
const leadKey = (id: string) => `eligibility_review:${id}`;
const payoutKey = (id: string) => `payout_task:${id}`;

const LETTER_TITLES: Record<LetterType, string> = {
  refund_decision: 'Review DRV letter: refund decision',
  document_request: 'Review DRV letter: document request',
  rejection: 'Review DRV letter: rejection',
  other: 'Review DRV letter',
};

type LetterRow = typeof lawFirmLetters.$inferSelect;

const letterOpen = (l: LetterRow) =>
  l.status === 'needs_review' || l.nextStepStatus === 'pending';
const letterTitle = (l: LetterRow) =>
  l.claimId ? LETTER_TITLES[l.letterType] : 'Match DRV letter to a claim';

const leadOpen = (l: Pick<Lead, 'status'>) => (l.status ?? 'open') === 'open';

async function taskByKey(
  tx: Executor,
  key: string
): Promise<StaffTaskRow | null> {
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, key))
    .limit(1);
  return found ? lockTask(tx, found.id) : null;
}

/** Closed, priority, escalation and text as on the payout alert. */
async function followPayout(
  tx: Executor,
  task: StaffTaskRow,
  p: PayoutTaskRow
): Promise<void> {
  if (p.status !== 'open') {
    if (task.status === 'open')
      await setClosed(
        tx,
        task,
        'done',
        p.resolvedBy,
        p.resolutionNote ?? 'Done'
      );
    return;
  }
  if (task.status !== 'open')
    await setReopened(tx, task, null, 'Still open in the payout section');
  await updateFacts(
    tx,
    task,
    null,
    {
      detail: p.detail,
      // Staff may raise the priority themselves; it is not lowered here.
      ...(p.urgent ? { priority: 'urgent' as const } : {}),
      escalatedAt: p.escalatedAt,
    },
    p.escalatedAt ? 'Escalated' : null
  );
}

export class StaffTaskSources {
  // ------------------------------------------------------- ATLAES check

  /** After the claim was put up for the check (also: up for it again). */
  static reviewStarted(
    exec: Executor,
    claimId: string,
    actorId: string | null
  ): Promise<void> {
    return guarded(exec, 'review started', { claimId }, async (tx) => {
      if (!(await reviewPending(tx, claimId))) return;
      await openForSource(tx, {
        type: 'application_review',
        dedupeKey: `application_review:${claimId}`,
        source: { type: 'claim_review', id: claimId },
        claimId,
        receivedAt: new Date(),
        rule: 'claim_submitted',
        actorId,
        reopenReason: 'Up for the check again',
      });
    });
  }

  /** The client uploaded a file for a correction asked in the check. */
  static correctionReceived(
    exec: Executor,
    claimId: string,
    customerTaskId: string
  ): Promise<void> {
    return guarded(exec, 'correction received', { claimId }, async (tx) => {
      if (!(await reviewPending(tx, claimId))) return;
      await openForSource(tx, {
        type: 'correction_review',
        dedupeKey: `correction_review:${customerTaskId}`,
        source: { type: 'claim_review', id: claimId },
        claimId,
        receivedAt: new Date(),
        rule: 'correction_uploaded',
      });
    });
  }

  /** After anything that can end the check; does nothing while it waits. */
  static reviewChanged(exec: Executor, claimId: string, by: By): Promise<void> {
    return guarded(exec, 'review changed', { claimId }, async (tx) => {
      if (await reviewPending(tx, claimId)) return;
      await closeForSource(tx, { claimId, types: [...REVIEW_TYPES] }, by);
    });
  }

  // -------------------------------------------------------- DRV letters

  static letterReceived(exec: Executor, letterId: string): Promise<void> {
    return guarded(exec, 'letter received', { letterId }, async (tx) => {
      const [l] = await tx
        .select()
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId))
        .limit(1);
      if (!l || !letterOpen(l)) return;
      if (l.claimId && !(await isGprClaim(tx, l.claimId))) return;
      await openForSource(tx, {
        type: 'drv_letter',
        dedupeKey: letterKey(l.id),
        source: { type: 'drv_letter', id: l.id },
        claimId: l.claimId,
        title: letterTitle(l),
        receivedAt: l.createdAt,
        rule: 'drv_letter_received',
      });
    });
  }

  /** Filed, moved, dismissed or handled. */
  static letterChanged(
    exec: Executor,
    letterId: string,
    by: By
  ): Promise<void> {
    return guarded(exec, 'letter changed', { letterId }, async (tx) => {
      const task = await taskByKey(tx, letterKey(letterId));
      if (!task) return;
      const [l] = await tx
        .select()
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId))
        .limit(1);
      const other = !!l?.claimId && !(await isGprClaim(tx, l.claimId));
      if (l && letterOpen(l) && !other) {
        // Moved back from a claim of another service.
        if (task.status !== 'open')
          await setReopened(tx, task, by.actorId, by.reason);
        await updateFacts(
          tx,
          task,
          by.actorId,
          { claimId: l.claimId, title: letterTitle(l) },
          by.reason
        );
      } else if (task.status === 'open') {
        await setClosed(
          tx,
          task,
          other ? 'cancelled' : 'done',
          by.actorId,
          other ? 'Filed to a claim of another service' : by.reason
        );
      }
    });
  }

  // ------------------------------------------- free eligibility reviews

  static reviewRequested(
    exec: Executor,
    lead: Pick<Lead, 'id' | 'createdAt'>
  ): Promise<void> {
    return guarded(exec, 'free review', { leadId: lead.id }, (tx) =>
      openForSource(tx, {
        type: 'eligibility_review',
        dedupeKey: leadKey(lead.id),
        source: { type: 'lead', id: lead.id },
        claimId: null,
        receivedAt: lead.createdAt,
        rule: 'free_review_requested',
      })
    );
  }

  /** Replied, closed or reopened; the same task, with its first clock. */
  static leadChanged(
    exec: Executor,
    lead: Pick<Lead, 'id' | 'status'>,
    by: By
  ): Promise<void> {
    return guarded(exec, 'lead changed', { leadId: lead.id }, async (tx) => {
      const task = await taskByKey(tx, leadKey(lead.id));
      if (!task) return;
      if (leadOpen(lead)) {
        if (task.status !== 'open')
          await setReopened(tx, task, by.actorId, by.reason);
      } else if (task.status === 'open')
        await setClosed(tx, task, 'done', by.actorId, by.reason);
    });
  }

  // ------------------------------------------------------ payout alerts

  /** `title`: the alert's label (PAYOUT_TASK_LABELS). */
  static payoutAlertOpened(
    exec: Executor,
    alert: PayoutTaskRow,
    title: string
  ): Promise<void> {
    return guarded(exec, 'payout alert', { alertId: alert.id }, async (tx) => {
      if (!(await isGprClaim(tx, alert.claimId))) return;
      await openForSource(tx, {
        type: 'payout_alert',
        dedupeKey: payoutKey(alert.id),
        source: { type: 'payout_task', id: alert.id },
        claimId: alert.claimId,
        title,
        detail: alert.detail,
        priority: alert.urgent ? 'urgent' : 'normal',
        receivedAt: alert.createdAt,
        rule: `payout_${alert.kind}`,
        onClosed: 'leave',
      });
    });
  }

  /** After any change to the alerts of a claim. */
  static payoutAlertsChanged(exec: Executor, claimId: string): Promise<void> {
    return guarded(exec, 'payout alerts', { claimId }, async (tx) => {
      const tasks: StaffTaskRow[] = await tx
        .select()
        .from(staffTasks)
        .where(
          and(
            eq(staffTasks.claimId, claimId),
            eq(staffTasks.sourceType, 'payout_task')
          )
        )
        .orderBy(staffTasks.id)
        .for('update');
      if (!tasks.length) return;
      const alerts: PayoutTaskRow[] = await tx
        .select()
        .from(payoutTasks)
        .where(
          inArray(
            payoutTasks.id,
            tasks.map((t) => t.sourceId!)
          )
        );
      for (const task of tasks) {
        const alert = alerts.find((a) => a.id === task.sourceId);
        if (alert) await followPayout(tx, task, alert);
      }
    });
  }

  // --------------------------------------------------------- safety net

  /**
   * Compares one automatic task with the record behind it and closes it
   * when nothing is left to do there.
   */
  static async refresh(exec: Executor, task: StaffTaskRow): Promise<void> {
    const { sourceType, sourceId } = task;
    if (task.status !== 'open' || !sourceType || !sourceId) return;
    const by: By = { actorId: null, reason: NOT_NEEDED };
    switch (sourceType) {
      case 'claim_review':
        return this.reviewChanged(exec, sourceId, by);
      case 'drv_letter':
        return this.letterChanged(exec, sourceId, by);
      case 'lead': {
        const [lead] = await exec
          .select({ id: leads.id, status: leads.status })
          .from(leads)
          .where(eq(leads.id, sourceId))
          .limit(1);
        return this.leadChanged(
          exec,
          lead ?? { id: sourceId, status: 'closed' },
          by
        );
      }
      case 'payout_task': {
        const [alert] = await exec
          .select({ claimId: payoutTasks.claimId })
          .from(payoutTasks)
          .where(eq(payoutTasks.id, sourceId))
          .limit(1);
        if (alert) return this.payoutAlertsChanged(exec, alert.claimId);
        return guarded(exec, 'payout alert gone', { sourceId }, async (tx) => {
          await closeForSource(tx, { dedupeKeys: [payoutKey(sourceId)] }, by);
        });
      }
    }
  }

  /**
   * Daily: closes automatic tasks whose record was settled in a way no hook
   * saw (e.g. deleted). Creates nothing. Returns how many it closed.
   */
  static async closeStale(): Promise<number> {
    const open: StaffTaskRow[] = await db
      .select()
      .from(staffTasks)
      .where(
        and(eq(staffTasks.status, 'open'), isNotNull(staffTasks.sourceId))
      );
    for (const task of open) await this.refresh(db, task);
    if (!open.length) return 0;
    const [still] = await db
      .select({ n: sql<number>`count(*)` })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.status, 'open'),
          inArray(
            staffTasks.id,
            open.map((t) => t.id)
          )
        )
      );
    return open.length - Number(still?.n ?? 0);
  }
}

/** Where the work behind an automatic task is done, for messages. */
export const SOURCE_HINTS: Record<string, string> = {
  claim_review:
    'It closes when you approve the claim or ask for a correction in the ATLAES check.',
  drv_letter: 'It closes when the letter is marked as handled or dismissed.',
  lead: 'It closes when the enquiry is marked as replied or closed.',
  payout_task: 'It closes when the alert is done in the payout section.',
};

export const taskTypeLabel = (type: string) =>
  STAFF_TASK_TYPES[type as keyof typeof STAFF_TASK_TYPES]?.label ?? type;
