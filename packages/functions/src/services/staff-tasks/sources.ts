/**
 * Automatic staff tasks: which event opens which task and when it is done
 * (handover v1.2 ch. 02, "Create the next task from the actual business
 * event"). The record behind a task (check, letter, enquiry, payout alert)
 * stays the only place where the work is done; the task follows it and
 * cannot be closed on its own.
 *
 *   application_review  GPR claim up for the ATLAES check → approved, sent
 *                       back for a correction, or no longer checked
 *   correction_review,  what a client sent for a request, "I need help" and
 *   client_request      "I need more time" (./client-requests.ts)
 *   upload_check        file the automatic check could not confirm → verified
 *                       or replaced (services/unchecked-uploads.ts)
 *   firm_release        approved and the filing date has come (daily job) →
 *                       released, or not ready any more (./release-ready.ts)
 *   application_by_hand another form than the V0901 is needed → a manager
 *                       recorded it (services/manual-application)
 *   drv_letter          letter in the DRV letter queue → handled or
 *                       dismissed; not for a client's copy of the decision,
 *                       which has its payout alert
 *   letter_original     DRV letter without a complete translation → a German
 *                       reader checked the original (drv-letters/original-check)
 *   rejection_review,   a letter that may reject the claim, and the objection
 *   objection_deadline  deadline → a manager decided (services/drv-rejections)
 *   outside_payment     payment handled outside the platform → acknowledged
 *   eligibility_review  free review requested → replied or closed
 *   payout_alert        entry in claims.payout_tasks → done there
 *   possible_duplicate  credit that may be a duplicate → a manager decided
 *                       (statement-import/duplicate-tasks.ts)
 *
 * GPR only. Work from before the feature gets its task when something
 * happens to it, or when a manager runs the backfill. Every hook runs in the event's transaction, in a
 * savepoint: a problem with the task is logged and never stops the event
 * (between a deploy and its migration the table is missing).
 */

import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  claimsTable,
  defaultHandlingRoute,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { clientRequests } from '../../drizzle/schema/client-requests';
import {
  lawFirmLetters,
  type LetterType,
} from '../../drizzle/schema/law-firm-letters';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  outsideHandoffs,
  type OutsideHandoffRow,
} from '../../drizzle/schema/outside-handoffs';
import { leads, type Lead } from '../../drizzle/schema/leads';
import {
  payoutTasks,
  type PayoutTaskRow,
} from '../../drizzle/schema/payout-emails';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { STAFF_TASK_TYPES, taskDueDate } from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { endedState, type EndedState } from '../claim-ended';
import { whenTableExists } from '../../utils/missing-table';
import { missingPapersOf } from '../orders';
import {
  checkKey,
  requestsOfClaim,
  requestsReady,
  syncRequestTasks,
} from './client-requests';
import { requestsBeforeMigration } from '../client-requests/before-migration';
import { guarded } from './guarded';
import { lettersWithoutTask, waitsForActions } from '../letter-actions/state';
import { syncOriginalTask } from '../drv-letters/original-check';
import { alertOverdue } from './overdue';
import { closeReleaseTaskUnlessReady } from './release-ready';
import {
  rebuildRejectionTasks,
  refreshRejection,
  syncRejectionOfLetter,
} from '../drv-rejections/tasks';
import {
  addEvents,
  closeForSource,
  lockTask,
  openForSource,
  releaseOwners,
  setClosed,
  setReopened,
  updateFacts,
  type Executor,
} from './store';

const REVIEW_TYPES = ['application_review', 'correction_review'] as const;
const OPEN_CLAIM_STATUSES = ['submitted', 'processing'];
const NOT_NEEDED = 'No longer needed';

export type AutomaticTaskType =
  | (typeof REVIEW_TYPES)[number]
  | 'eligibility_review'
  | 'drv_letter'
  | 'payout_alert'
  | 'senior_review'
  | 'possible_duplicate';
const AUTOMATIC_TASK_TYPES: readonly AutomaticTaskType[] = [
  ...REVIEW_TYPES,
  'eligibility_review',
  'drv_letter',
  'payout_alert',
  'senior_review',
  'possible_duplicate',
];

export interface BackfillResult {
  dryRun: boolean;
  /** Open work without an open task before the run, per type. */
  missing: Record<AutomaticTaskType, number>;
  /** After the run; above 0: see "Staff task not updated" in the log. */
  stillMissing: Record<AutomaticTaskType, number>;
}

export interface By {
  /** Staff member; null for a client, the firm or the system. */
  actorId: string | null;
  reason: string;
}

export { guarded };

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

interface ReviewState {
  /** The ATLAES check of this GPR claim is waiting for staff. */
  pending: boolean;
  withdrawn: boolean;
  /** Ordered, and a paper is still to come: nothing to check yet. */
  papersMissing: boolean;
  since: Date;
}

async function reviewState(
  tx: Executor,
  claimId: string
): Promise<ReviewState | null> {
  const [row] = await tx
    .select({
      status: claimsTable.status,
      reviewStatus: claimsTable.reviewStatus,
      reviewStatusAt: claimsTable.reviewStatusAt,
      createdAt: claimsTable.createdAt,
      orderFlow: claimsTable.orderFlow,
      handlingRoute: claimsTable.handlingRoute,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      ended: sql<EndedState | null>`${endedState}`,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) return null;
  const caseType = resolveCaseType(row);
  return {
    pending:
      caseType === 'drv_refund' &&
      row.reviewStatus === 'pending' &&
      OPEN_CLAIM_STATUSES.includes(row.status ?? '') &&
      !row.ended &&
      (row.handlingRoute ?? defaultHandlingRoute(caseType)) === 'law_firm',
    withdrawn: row.ended === 'withdrawn',
    papersMissing:
      (await missingPapersOf({ id: claimId, orderFlow: row.orderFlow }, tx))
        .length > 0,
    since: row.reviewStatusAt ?? row.createdAt ?? new Date(),
  };
}

const reviewPending = async (tx: Executor, claimId: string) => {
  const state = await reviewState(tx, claimId);
  return !!state?.pending && !state.papersMissing;
};

/**
 * The check is waiting and nothing says so yet: no task for the
 * application, and no correction that came back (it has its own).
 */
async function needsApplicationTask(
  tx: Executor,
  claimId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        eq(staffTasks.type, 'application_review')
      )
    )
    .limit(1);
  if (row) return false;
  const requests =
    (await requestsOfClaim(tx, claimId)) ??
    (await requestsBeforeMigration({ claimIds: [claimId] }, tx));
  return !requests.some(
    (r) => r.kind === 'correction' && r.state === 'received'
  );
}

/** Tasks for corrections from before migration 0075 that were replaced. */
async function tasksWithoutRequest(
  tx: Executor,
  claimId: string
): Promise<string[]> {
  const tasks: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        eq(staffTasks.type, 'correction_review')
      )
    );
  if (!tasks.length) return [];
  const requests = await requestsOfClaim(tx, claimId);
  // Before the migration every task is without one: nothing to conclude.
  if (!requests) return [];
  const known = requests.map((r) => checkKey(r.id));
  return tasks.flatMap(({ key }) => (key && !known.includes(key) ? [key] : []));
}

/** The task for a pending check that has none open; its first clock. */
const openPendingReview = (
  tx: Executor,
  claimId: string,
  since: Date,
  by?: By
): Promise<void> =>
  openForSource(tx, {
    type: 'application_review',
    dedupeKey: `application_review:${claimId}`,
    source: { type: 'claim_review', id: claimId },
    claimId,
    rule: 'claim_submitted',
    receivedAt: since,
    actorId: by?.actorId,
    onClosed: 'old_clock',
    reopenReason: by?.reason ?? 'Still waiting for the check',
  });

/** Another form than the V0901 is needed (services/manual-application). */
async function applicationByHand(
  tx: Executor,
  claimId: string,
  by: By
): Promise<void> {
  // Loaded on use: that folder imports this one.
  const { syncManualTask } = await import('../manual-application/state');
  await syncManualTask(tx, claimId, by);
}

const letterKey = (id: string) => `drv_letter:${id}`;
const leadKey = (id: string) => `eligibility_review:${id}`;
const reviewKey = (id: string) => `senior_review:${id}`;
const payoutKey = (id: string) => `payout_task:${id}`;
const outsideKey = (handoffId: string) => `outside_payment:${handoffId}`;

const LETTER_TITLES: Record<LetterType, string> = {
  refund_decision: 'Review DRV letter: refund decision',
  document_request: 'Review DRV letter: document request',
  rejection: 'Review DRV letter: rejection',
  other: 'Review DRV letter',
};

type LetterRow = typeof lawFirmLetters.$inferSelect;

const letterOpen = (l: LetterRow) =>
  // The client's copy of the decision is worked under its payout alert.
  l.channel !== 'client_decision' &&
  (l.status === 'needs_review' || l.nextStepStatus === 'pending');
const letterTitle = (l: LetterRow) =>
  l.status === 'outside'
    ? 'DRV letter handled outside: get the acknowledgement'
    : l.claimId
      ? LETTER_TITLES[l.letterType]
      : l.knownClaimId
        ? 'Confirm the claim of a DRV letter'
        : 'Match DRV letter to a claim';
/** The case, or the one it was handed in for while that is not confirmed. */
const letterClaim = (l: LetterRow) => l.claimId ?? l.knownClaimId;
/** Staff's e-mail letters count from the day the e-mail arrived. */
const letterReceivedAt = (l: LetterRow) =>
  l.channel === 'staff_email' && l.receivedDate
    ? new Date(`${l.receivedDate}T12:00:00Z`)
    : l.createdAt;

/** A new day for an open task, with its trace. */
async function redate(
  tx: Executor,
  task: StaffTaskRow,
  dueDate: IsoDate,
  by: By
): Promise<void> {
  if (task.dueDate === dueDate) return;
  await tx
    .update(staffTasks)
    .set({ dueDate, overdueAlertedAt: null, updatedAt: new Date() })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, by.actorId, [
    {
      action: 'due_date_changed',
      from: task.dueDate,
      to: dueDate,
      reason: by.reason,
    },
  ]);
}

async function letterDue(tx: Executor, l: LetterRow): Promise<IsoDate> {
  const { targets, closures } = await OpsSettingsService.forStaffTasks(tx);
  return taskDueDate(
    'drv_letter',
    todayBerlin(letterReceivedAt(l)),
    closures,
    targets.drv_letter
  );
}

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
  const worse =
    (p.urgent && !task.sourceUrgent) ||
    (!!p.escalatedAt &&
      p.escalatedAt.getTime() !== task.escalatedAt?.getTime());
  await updateFacts(
    tx,
    task,
    null,
    {
      detail: p.detail,
      // Raised once per change for the worse: staff may lower it again.
      ...(worse ? { priority: 'urgent' as const } : {}),
      sourceUrgent: p.urgent,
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
      await applicationByHand(tx, claimId, { actorId, reason: NOT_NEEDED });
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

  /**
   * After anything that can end the check or bring it back (approved,
   * status, route, withdrawal, a correction asked or settled): closes the
   * task, or opens it again, and brings the tasks of the claim's requests
   * and document reminders in line.
   */
  static reviewChanged(exec: Executor, claimId: string, by: By): Promise<void> {
    return guarded(exec, 'review changed', { claimId }, async (tx) => {
      const state = await reviewState(tx, claimId);
      if (!state?.pending) {
        const status = state?.withdrawn ? 'cancelled' : 'done';
        await closeForSource(
          tx,
          { claimId, types: ['application_review'] },
          by,
          status
        );
        await closeForSource(
          tx,
          { dedupeKeys: await tasksWithoutRequest(tx, claimId) },
          by,
          status
        );
      } else if (
        !state.papersMissing &&
        (await needsApplicationTask(tx, claimId))
      )
        await openPendingReview(tx, claimId, state.since, by);
      await syncRequestTasks(tx, claimId, by);
      await closeReleaseTaskUnlessReady(tx, claimId, by);
      // Loaded on use: that folder imports this one.
      const { syncReminderTasks } =
        await import('../client-reminders/follow-up');
      await syncReminderTasks(tx, claimId, by);
      await applicationByHand(tx, claimId, by);
    });
  }

  /** A request of this claim changed; `movedDate`: the client gave a date. */
  static requestsChanged(
    exec: Executor,
    claimId: string,
    by: By,
    opts: { movedDate?: string } = {}
  ): Promise<void> {
    return guarded(exec, 'client requests changed', { claimId }, (tx) =>
      syncRequestTasks(tx, claimId, by, opts)
    );
  }

  // -------------------------------------------------------- DRV letters

  static letterReceived(exec: Executor, letterId: string): Promise<void> {
    return this.letterChanged(exec, letterId, {
      actorId: null,
      reason: 'Letter received',
    });
  }

  /**
   * Uploaded, filed, moved, dismissed or handled. Opens the task of an open
   * letter that has none (uploaded before there were tasks).
   */
  static async letterChanged(
    exec: Executor,
    letterId: string,
    by: By
  ): Promise<void> {
    await syncRejectionOfLetter(exec, letterId, by);
    return guarded(exec, 'letter changed', { letterId }, async (tx) => {
      await syncOriginalTask(tx, letterId, by);
      const task = await taskByKey(tx, letterKey(letterId));
      const [l] = await tx
        .select()
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId))
        .limit(1);
      const claimId = l ? letterClaim(l) : null;
      const other = !!claimId && !(await isGprClaim(tx, claimId));
      // Reviewed: what is left has a task for each action.
      const toReview =
        !!l && letterOpen(l) && !(await waitsForActions(tx, letterId));
      if (!task) {
        if (!toReview || other) return;
        return openForSource(tx, {
          type: 'drv_letter',
          dedupeKey: letterKey(l.id),
          source: { type: 'drv_letter', id: l.id },
          claimId,
          title: letterTitle(l),
          receivedAt: letterReceivedAt(l),
          rule: 'drv_letter_received',
        });
      }
      if (toReview && !other) {
        // Moved back from a claim of another service.
        if (task.status !== 'open')
          await setReopened(tx, task, by.actorId, by.reason);
        await updateFacts(
          tx,
          task,
          by.actorId,
          { claimId, title: letterTitle(l) },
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

  // ------------------------------------------- handled outside platform

  /**
   * Handed over, acknowledged or taken back. A letter keeps its task, due on
   * the agreed day; a payment gets one, as unmatched payments have none.
   */
  static outsideChanged(
    exec: Executor,
    h: OutsideHandoffRow,
    by: By
  ): Promise<void> {
    return guarded(exec, 'handled outside', { id: h.id }, async (tx) => {
      const waiting = !h.acknowledgedAt && !h.reversedAt;
      if (h.letterId) {
        await this.letterChanged(tx, h.letterId, by);
        const task = await taskByKey(tx, letterKey(h.letterId));
        if (!task || task.status !== 'open') return;
        const [l] = await tx
          .select()
          .from(lawFirmLetters)
          .where(eq(lawFirmLetters.id, h.letterId))
          .limit(1);
        if (waiting) {
          // Without a deadline the letter keeps its own target.
          if (h.deadline) await redate(tx, task, h.deadline, by);
        } else if (h.reversedAt && l)
          await redate(tx, task, await letterDue(tx, l), by);
        return;
      }
      const task = await taskByKey(tx, outsideKey(h.id));
      if (waiting && !task)
        return openForSource(tx, {
          type: 'outside_payment',
          dedupeKey: outsideKey(h.id),
          source: { type: 'outside_handoff', id: h.id },
          claimId: null,
          detail: `Reference outside the platform: ${h.externalReference}`,
          receivedAt: h.createdAt,
          dueDate: h.deadline ?? undefined,
          exactDueDate: true,
          rule: 'payment_handled_outside',
          actorId: by.actorId,
        });
      if (!waiting && task?.status === 'open')
        await setClosed(
          tx,
          task,
          h.reversedAt ? 'cancelled' : 'done',
          by.actorId,
          by.reason
        );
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
        onClosed: 'old_clock',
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
      const task = await taskByKey(tx, payoutKey(alert.id));
      if (task) return followPayout(tx, task, alert);
      await openForSource(tx, {
        type: 'payout_alert',
        dedupeKey: payoutKey(alert.id),
        source: { type: 'payout_task', id: alert.id },
        claimId: alert.claimId,
        title,
        detail: alert.detail,
        priority: alert.urgent ? 'urgent' : 'normal',
        sourceUrgent: alert.urgent,
        escalatedAt: alert.escalatedAt,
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

  // --------------------------------------------------- six-month review

  /** Due, finished or cancelled (client_update_tasks, senior_review). */
  static seniorReviewChanged(
    exec: Executor,
    reviewId: string,
    by: By
  ): Promise<void> {
    return guarded(exec, 'six-month review', { reviewId }, async (tx) => {
      const [r] = await tx
        .select()
        .from(clientUpdateTasks)
        .where(
          and(
            eq(clientUpdateTasks.id, reviewId),
            eq(clientUpdateTasks.kind, 'senior_review')
          )
        )
        .limit(1);
      if (r?.status === 'open')
        return openForSource(tx, {
          type: 'senior_review',
          dedupeKey: reviewKey(reviewId),
          source: { type: 'senior_review', id: reviewId },
          claimId: r.claimId,
          receivedAt: r.createdAt ?? new Date(),
          rule: 'six_months_without_decision',
        });
      await closeForSource(
        tx,
        { dedupeKeys: [reviewKey(reviewId)] },
        by,
        r?.status === 'done' ? 'done' : 'cancelled'
      );
    });
  }

  // -------------------------------------------------------------- owners

  /** This person's role changed: they let go of what they may not own. */
  static ownerChanged(
    exec: Executor,
    userId: string,
    actorId: string | null
  ): Promise<void> {
    return guarded(exec, 'owner changed', { userId }, async (tx) => {
      await releaseOwners(tx, actorId, userId);
    });
  }

  // ----------------------------------------------------------- backfill

  /**
   * Open work without an open task: what was there before the tasks, or
   * whose task could not be written. GPR only. `since`: only work received
   * from then on.
   */
  static async missing(
    types: readonly AutomaticTaskType[] = AUTOMATIC_TASK_TYPES,
    since: Date | null = null
  ): Promise<{ type: AutomaticTaskType; open: () => Promise<void> }[]> {
    const wanted = (...t: AutomaticTaskType[]) =>
      t.some((x) => types.includes(x));
    const found: { type: AutomaticTaskType; open: () => Promise<void> }[] = [];
    const noOpenTask = (prefix: string, id: SQLWrapper) =>
      sql`not exists (select 1 from ${staffTasks} where ${staffTasks.dedupeKey} = ${prefix} || ${id}::text and ${staffTasks.status} = 'open')`;

    const checks =
      !wanted('application_review', 'correction_review') ||
      (await requestsReady(db));
    if (!checks)
      logger.warn(
        '[StaffTasks] client requests are not migrated yet: applications and corrections to check are left for the next run'
      );

    if (checks && wanted('application_review')) {
      const rows: { id: string }[] = await db
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.reviewStatus, 'pending'))
        .orderBy(claimsTable.reviewStatusAt);
      for (const { id } of rows) {
        const state = await reviewState(db, id);
        if (!state?.pending || (since && state.since < since)) continue;
        if (!(await needsApplicationTask(db, id))) continue;
        found.push({
          type: 'application_review',
          open: () =>
            this.reviewChanged(db, id, {
              actorId: null,
              reason: 'Still waiting for the check',
            }),
        });
      }
    }
    if (checks && wanted('correction_review')) {
      const rows: { id: string; claimId: string }[] = await whenTableExists(
        () =>
          db
            .select({ id: clientRequests.id, claimId: clientRequests.claimId })
            .from(clientRequests)
            .innerJoin(claimsTable, eq(claimsTable.id, clientRequests.claimId))
            .where(
              and(
                eq(clientRequests.state, 'received'),
                sql`${endedState} is null`,
                since ? gte(clientRequests.receivedAt, since) : undefined,
                noOpenTask('correction_review:', clientRequests.id)
              )
            )
            .orderBy(clientRequests.receivedAt),
        []
      );
      for (const r of rows) {
        if (!(await isGprClaim(db, r.claimId))) continue;
        found.push({
          type: 'correction_review',
          open: () =>
            this.requestsChanged(db, r.claimId, {
              actorId: null,
              reason: 'Still waiting for the check',
            }),
        });
      }
    }
    if (wanted('drv_letter')) {
      const rows: LetterRow[] = await db
        .select()
        .from(lawFirmLetters)
        .where(
          and(
            or(
              eq(lawFirmLetters.status, 'needs_review'),
              eq(lawFirmLetters.nextStepStatus, 'pending')
            ),
            since ? gte(lawFirmLetters.createdAt, since) : undefined,
            noOpenTask('drv_letter:', lawFirmLetters.id)
          )
        )
        .orderBy(lawFirmLetters.createdAt);
      for (const l of rows) {
        const claimId = letterClaim(l);
        if (!letterOpen(l) || (claimId && !(await isGprClaim(db, claimId))))
          continue;
        found.push({
          type: 'drv_letter',
          open: () => this.letterReceived(db, l.id),
        });
      }
    }
    if (wanted('eligibility_review')) {
      const rows: Lead[] = await db
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.type, 'gpr-elig-review'),
            or(isNull(leads.status), eq(leads.status, 'open')),
            since ? gte(leads.createdAt, since) : undefined,
            noOpenTask('eligibility_review:', leads.id)
          )
        )
        .orderBy(leads.createdAt);
      for (const lead of rows)
        found.push({
          type: 'eligibility_review',
          open: () => this.reviewRequested(db, lead),
        });
    }
    if (wanted('senior_review')) {
      const rows: { id: string }[] = await db
        .select({ id: clientUpdateTasks.id })
        .from(clientUpdateTasks)
        .where(
          and(
            eq(clientUpdateTasks.kind, 'senior_review'),
            eq(clientUpdateTasks.status, 'open'),
            since ? gte(clientUpdateTasks.createdAt, since) : undefined,
            noOpenTask('senior_review:', clientUpdateTasks.id)
          )
        )
        .orderBy(clientUpdateTasks.createdAt);
      for (const r of rows)
        found.push({
          type: 'senior_review',
          open: () =>
            this.seniorReviewChanged(db, r.id, {
              actorId: null,
              reason: 'Still open',
            }),
        });
    }
    if (wanted('payout_alert')) {
      const rows: PayoutTaskRow[] = await db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.status, 'open'),
            since ? gte(payoutTasks.createdAt, since) : undefined,
            noOpenTask('payout_task:', payoutTasks.id)
          )
        )
        .orderBy(payoutTasks.createdAt);
      // Loaded on use: the payout e-mails import this file.
      const { PAYOUT_TASK_LABELS } = await import('../payout-emails');
      for (const alert of rows) {
        if (!(await isGprClaim(db, alert.claimId))) continue;
        found.push({
          type: 'payout_alert',
          open: () =>
            this.payoutAlertOpened(
              db,
              alert,
              PAYOUT_TASK_LABELS[
                alert.kind as keyof typeof PAYOUT_TASK_LABELS
              ] ?? STAFF_TASK_TYPES.payout_alert.label
            ),
        });
      }
    }
    if (wanted('possible_duplicate')) {
      // Loaded on use: the statement import uses this folder.
      const { duplicateKey, openDuplicates, syncDuplicateTasks } =
        await import('../statement-import/duplicate-tasks');
      for (const d of await openDuplicates()) {
        if (since && d.since < since) continue;
        const task = await taskByKey(db, duplicateKey(d.id));
        if (task?.status !== 'open')
          found.push({
            type: 'possible_duplicate',
            open: () => syncDuplicateTasks(null),
          });
      }
    }
    return found;
  }

  /**
   * One-off, started by a manager after the deploy: tasks for work already
   * open, with the time it was really received. Safe to repeat; sends
   * nothing. `dryRun` only counts.
   */
  static async backfill(
    dryRun: boolean,
    actorId: string
  ): Promise<BackfillResult> {
    const before = await this.missing();
    const count = (list: { type: AutomaticTaskType }[]) =>
      Object.fromEntries(
        AUTOMATIC_TASK_TYPES.map((t) => [
          t,
          list.filter((x) => x.type === t).length,
        ])
      ) as Record<AutomaticTaskType, number>;
    const missing = count(before);
    if (dryRun) return { dryRun, missing, stillMissing: missing };
    for (const m of before) await m.open();
    const stillMissing = count(await this.missing());
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'staff_tasks_backfilled',
      resource: 'staff_tasks',
      details: { missing, stillMissing },
    });
    return { dryRun, missing, stillMissing };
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
      case 'firm_release':
        return closeReleaseTaskUnlessReady(exec, sourceId, by);
      case 'manual_application':
        return applicationByHand(exec, sourceId, by);
      case 'claim_upload': {
        // Loaded on use: that file imports this one.
        const { syncUploadTask } = await import('../unchecked-uploads');
        return syncUploadTask(exec, sourceId, by);
      }
      case 'claim_identity': {
        const { syncIdentityTask } = await import('../identity-window');
        return syncIdentityTask(exec, sourceId, by);
      }
      case 'client_reminder': {
        const { syncReminderTasks } =
          await import('../client-reminders/follow-up');
        return syncReminderTasks(exec, sourceId, by);
      }
      case 'client_request': {
        if (task.claimId) return this.requestsChanged(exec, task.claimId, by);
        return guarded(exec, 'request gone', { sourceId }, async (tx) => {
          await closeForSource(tx, { dedupeKeys: [task.dedupeKey!] }, by);
        });
      }
      case 'clarification': {
        // Loaded on use: that file imports this folder.
        const { syncDiscrepancyTask } =
          await import('../clarifications/decision');
        return syncDiscrepancyTask(exec, sourceId, by);
      }
      case 'drv_letter':
        return this.letterChanged(exec, sourceId, by);
      case 'letter_text':
        return syncOriginalTask(exec, sourceId, by);
      case 'letter_action': {
        // Loaded on use: that file imports this one.
        const { refreshActionTask } = await import('../letter-actions');
        return refreshActionTask(exec, task, by);
      }
      case 'drv_rejection':
        return refreshRejection(exec, sourceId);
      case 'complaint': {
        // Loaded on use: that file imports this one.
        const { syncDecisionTask } = await import('../complaints/calls');
        return syncDecisionTask(exec, sourceId);
      }
      case 'service_check': {
        // Loaded on use: that file imports the store of this one.
        const { syncCheckTask } = await import('../service-checks/tasks');
        return syncCheckTask(exec, sourceId);
      }
      case 'drv_objection': {
        const { refreshObjection } = await import('../objections/tasks');
        return refreshObjection(exec, { id: sourceId });
      }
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
      case 'office_action': {
        // Loaded on use: that file imports this one.
        const { syncCallTasks } = await import('../office-calls/link');
        return task.claimId ? syncCallTasks(exec, task.claimId) : undefined;
      }
      case 'senior_review':
        return this.seniorReviewChanged(exec, sourceId, by);
      case 'email_backlog': {
        // Loaded on use: that file imports the store of this one.
        const { syncStuckBacklog } = await import('../payout-emails/stuck');
        return syncStuckBacklog(exec);
      }
      case 'outside_handoff': {
        const [h] = await exec
          .select()
          .from(outsideHandoffs)
          .where(eq(outsideHandoffs.id, sourceId))
          .limit(1);
        if (h) return this.outsideChanged(exec, h, by);
        return guarded(exec, 'handoff gone', { sourceId }, async (tx) => {
          await closeForSource(tx, { dedupeKeys: [outsideKey(sourceId)] }, by);
        });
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
      case 'summitfx_question': {
        // Loaded on use: that file imports this one's store.
        const { syncQuestionTask } =
          await import('../summitfx-portal/questions');
        return syncQuestionTask(exec, sourceId, by);
      }
      case 'friend_reward': {
        // Loaded on use: that file imports this folder.
        const { syncRewardTask } = await import('../friend-referrals/rewards');
        return syncRewardTask(exec, sourceId);
      }
      case 'partner_hold': {
        // Loaded on use: that file imports this one's store.
        const { syncPartnerConflictTask } = await import('../partner-holds');
        return syncPartnerConflictTask(exec, sourceId);
      }
      case 'inactive_order': {
        // Loaded on use: that file imports the task service.
        const { syncInactiveOrder } = await import('../inactive-orders');
        return syncInactiveOrder(exec, sourceId);
      }
      case 'possible_duplicate': {
        const { syncDuplicateTasks } =
          await import('../statement-import/duplicate-tasks');
        return syncDuplicateTasks(null, exec);
      }
    }
  }

  /**
   * Daily: closes automatic tasks whose record was settled in a way no hook
   * saw (e.g. deleted). Returns how many it closed.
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

  /**
   * The daily check: closes stale tasks, releases owners who lost the right
   * to a task, and opens a missing task of the sources that write it
   * after their own record. Only for work newer than the first task there
   * is: older work is the manager's decision (`backfill`). Last, tasks
   * overdue too long are shown to a manager; `alerted` is null when only
   * that failed. Every step runs, whatever became of the ones before; then
   * the first error is thrown.
   */
  static async daily(): Promise<{
    closed: number;
    released: number;
    opened: number;
    alerted: number | null;
  }> {
    const errors: unknown[] = [];
    const step = async (what: string, run: () => Promise<number>) => {
      try {
        return await run();
      } catch (error) {
        logger.error(`Staff task check: ${what} failed`, toErrorMeta(error));
        errors.push(error);
        return 0;
      }
    };
    const closed = await step('stale tasks', () => this.closeStale());
    const released = await step('owners', () =>
      db.transaction((tx: any) => releaseOwners(tx, null))
    );
    const opened = await step('missing tasks', async () => {
      const [first] = await db
        .select({ at: staffTasks.createdAt })
        .from(staffTasks)
        .orderBy(staffTasks.createdAt)
        .limit(1);
      const missing = first
        ? await this.missing(
            [
              'eligibility_review',
              'payout_alert',
              'senior_review',
              'possible_duplicate',
            ],
            first.at
          )
        : [];
      for (const m of missing) await m.open();
      return missing.length;
    });
    const letters = await step('letters to review', async () => {
      const without = await lettersWithoutTask(db);
      for (const id of without)
        await this.letterChanged(db, id, {
          actorId: null,
          reason: 'Still to review',
        });
      return without.length - (await lettersWithoutTask(db)).length;
    });
    const rebuilt = await step('rejection alarms', rebuildRejectionTasks);
    await step('applications by hand', async () => {
      const { syncManualTasks } = await import('../manual-application/state');
      return syncManualTasks();
    });
    await step('objections', async () => {
      // Loaded on use: that file imports this one.
      const { ObjectionsService } = await import('../objections');
      return ObjectionsService.daily();
    });
    await step('messages held by a withdrawal', async () => {
      // Loaded on use, as above.
      const { syncAllHeldMessages } =
        await import('../drv-rejections/held-message');
      return syncAllHeldMessages();
    });
    await step('additional services', async () => {
      const { syncOpenChecks } = await import('../service-checks/tasks');
      return syncOpenChecks();
    });
    const alerted = await alertOverdue().catch((error: unknown) => {
      logger.error('Overdue staff tasks not alerted', toErrorMeta(error));
      return null;
    });
    if (errors.length) throw errors[0];
    return { closed, released, opened: opened + letters + rebuilt, alerted };
  }
}

/** Where the work behind an automatic task is done, for messages. */
export const SOURCE_HINTS: Record<string, string> = {
  claim_review:
    'It closes when you approve the claim or ask for a correction in the ATLAES check.',
  client_request:
    'It closes when you settle the request, or put its date right, under “Requests to the client” on the claim.',
  clarification:
    'It closes when you settle the client’s message under “Kontenklärung” on the claim.',
  client_reminder:
    'It closes when the documents arrive, or when you record the follow-up under “Document reminders” on the claim.',
  firm_release:
    'It closes when you release the case to the law firm in the ATLAES check.',
  manual_application:
    'It closes when a manager records the form under “Application by hand” on the claim.',
  claim_upload:
    'It closes when the file is marked as verified or replaced in the ATLAES check.',
  claim_identity:
    'It closes when the reported changes are marked as checked under “Identity step” on the claim.',
  drv_letter: 'It closes when the letter is marked as handled or dismissed.',
  letter_text:
    'It closes when a German reader confirms the original on the letter.',
  letter_action:
    'It closes when the action is settled under “Actions” on the letter; a question about its deadline also when the dates are put right there.',
  drv_rejection:
    'It closes when a manager decides under “DRV rejection” on the claim or the letter.',
  complaint:
    'It closes when a manager decides under “Complaints to the pension office” on the claim.',
  inactive_order:
    'It closes when a manager records the decision under Inactive orders, or when the client answers.',
  drv_objection:
    'It closes when the message is sent, the review is decided or the outcome is recorded under “DRV rejection” on the claim.',
  service_check:
    'It closes when you publish a finding or record the next step under “Additional services”.',
  outside_handoff:
    'It closes when the acknowledgement is recorded under Funds received.',
  lead: 'It closes when the enquiry is marked as replied or closed.',
  summitfx_question:
    'It closes when you answer SummitFX under “Payout” on the claim.',
  payout_task: 'It closes when the alert is done in the payout section.',
  office_action: 'It closes when the call is logged under “DRV calls”.',
  senior_review:
    'It closes when the six-month review is finished under “Client e-mails” on the claim.',
  possible_duplicate:
    'It closes when a manager books or dismisses the payment under Funds received.',
  email_backlog:
    'It closes by itself when every one of these e-mails has its own task.',
  internal_review:
    'It closes when a manager answers the question under “Internal reviews” on the claim.',
  privacy_request: 'It closes when a manager completes the privacy request.',
  friend_reward:
    'It closes when a manager declines the reward or records its transfer under Friend referrals.',
  partner_hold:
    'It closes when a manager decides on the conflict under “Partner” on the claim.',
  retention_batch:
    'It closes when a manager approves the trial run or marks it as not used.',
};

export const taskTypeLabel = (type: string) =>
  STAFF_TASK_TYPES[type as keyof typeof STAFF_TASK_TYPES]?.label ?? type;
