/**
 * Escrow payout e-mails and admin follow-ups (owner spec "GPR and bAV
 * escrow payouts", v1.0, 30 Oct 2026).
 *
 * `run(claimId)` loads a fresh snapshot of the case, asks the planner
 * (planner.ts) what is due and executes it: e-mails through the send-once
 * log, admin tasks once per case event (with an ops notice). Called after
 * every payout event (decision recorded or published, funds matched,
 * review answered, signed, transfer recorded, receipt confirmed) and by
 * the daily cron for the timers. Never throws to the caller.
 */

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  notLike,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { env } from '../../utils/env';
import { forbiddenMessage, type Capability } from '../../utils/staff-roles';
import { logger, toErrorMeta } from '../../utils/logger';
import { downloadFile } from '../../utils/s3';
import { documents, users } from '../../drizzle/schema/shared';
import {
  claimsTable,
  contractWithdrawals,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { clientTransfer, type ClientTransfer } from '../payout-queue/lines';
import { clientIsPaid, isUnsent } from '../payout-queue/unsent';
import {
  DEADLINE_TASK_KINDS,
  payoutEmailLog,
  payoutTasks,
  type PayoutTaskKind,
} from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
import { formatLongDate } from '../client-updates/schedule';
import { sendTaskNoticeEmail } from '../client-updates/emails/send';
import { isDirectDrvRefund } from '../drv-pack/route';
import { PayoutAccountsService } from '../payout-accounts';
import { escalateTask } from '../staff-tasks/escalation';
import { StaffRolesService } from '../staff-roles';
import { StaffTaskSources } from '../staff-tasks/sources';
import { OpsSettingsService } from '../ops-settings';
import {
  formalDeadline,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import {
  isContactPaused,
  isStoppedByAssignment,
  readinessGated,
} from '../payout-flow/readiness';
import {
  caseReference,
  REFUND_TASK_KINDS,
  refundCase,
  RefundDocumentsService,
  refundItems,
  refundTask,
} from '../payout-flow/refund-documents';
import {
  activeDelay,
  fullyConfirmed,
  PayoutConfirmationService,
} from '../payout-flow/confirmations';
import { RefundConfirmationService } from '../payout-flow/refund-confirmation';
import { PayoutSummaryService } from '../payout-flow/summary';
import { isAdditionalRefund } from '../payout-flow/additional-award';
import { PayoutCompletionService } from '../payout-flow/completion';
import { rematchPending } from '../payout-flow/match-hold';
import {
  executionStage,
  holdStep,
  REPORTED_HOLD,
  openHolds,
} from '../payout-flow/release-holds';
import { clientDecision, latestPublished } from '../payout-flow/decision-order';
import { freshReviewDate, refreshReviewDate } from '../payout-flow/review-date';
import {
  renderPayoutEmailHtml,
  renderPayoutEmailText,
} from '../gpr-payout/email-templates/layout';
import { noteAction, olderPayout } from './older';
import {
  endedText,
  planPayoutActions,
  type PlannedAction,
  type PlannerCase,
  type PlannerRelease,
} from './planner';
import {
  missingFields,
  payoutEmail,
  PAYOUT_TEMPLATE_VERSION,
  PRODUCT_FIELDS,
  type PayoutEmailVars,
  type PayoutProduct,
} from './templates';
import { clientReplyTo, mailBrandForClaim } from '../mail-brand';
import { payoutLinkQuery } from '../service-scope';
import { stuckEmails, syncStuckBacklog } from './stuck';
import {
  alertEndedPayout,
  endedCauses,
  stoppedByWithdrawal,
} from './ended-claim';
import {
  REVIEW_TEMPLATE,
  ReviewInvitationService,
  reviewInvitationKey,
} from './review-invitation';
import { senderIdentity } from './signers';
import {
  arrivedAfterMatch,
  newerUncheckedDecision,
} from '../unchecked-decisions';
import { sendRawPayoutEmail, type RawMailAttachment } from './send';

type ClaimRow = typeof claimsTable.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;
type DecisionRow = typeof payoutDecisions.$inferSelect;

const berlinDate = (d: Date | null | undefined): IsoDate | null =>
  d ? todayBerlin(d) : null;

export function productOf(claim: Pick<ClaimRow, 'caseType'>): PayoutProduct {
  return claim.caseType === 'bav_cashout' ? 'bav' : 'gpr';
}

/** "€4,256.50"; other currencies with their ISO code. */
export function formatMoney(amount: number, currency = 'EUR'): string {
  const c = currency.toUpperCase();
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: c,
      currencyDisplay: c === 'EUR' ? 'symbol' : 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(amount)
      .replace(/ /g, ' ');
  } catch {
    return `${c} ${amount.toFixed(2)}`;
  }
}

/** Last four characters of the account, when there is one. */
export function accountEnding(account: PayoutAccount | null): string | null {
  const raw = (account?.iban || account?.accountNumber || '').replace(
    /\s+/g,
    ''
  );
  return raw.length >= 4 ? raw.slice(-4) : null;
}

function adminClaimUrl(claimId: string): string {
  return `${env.ADMIN_URL.replace(/\/$/, '')}/claims/${claimId}`;
}

function accountBase(): string {
  const base = (process.env.GPR_FRONTEND_URL || env.FRONTEND_URL).replace(
    /\/$/,
    ''
  );
  return `${base}/account`;
}

export const PAYOUT_TASK_LABELS: Record<PayoutTaskKind, string> = {
  missing_funds: 'Funds missing after the decision',
  missing_decision: 'Decision missing after the funds',
  review_late_document: 'Review due soon: decision received late',
  review_overdue: 'Decision review overdue',
  review_issue: 'Client reported an issue with the decision',
  no_signature: 'Payment instruction still not signed',
  ended_claim_payout:
    'Payout on a rejected/withdrawn claim: decide whether it goes on',
  invite_payout_customer: 'Payout customer is ready: send the invitation',
  transfer_record_incomplete: 'Record the SummitFX payment to the client',
  payment_not_received: 'Client reports the payment has not arrived',
  email_fields_missing: 'Payout e-mail blocked: data missing',
  decision_upload: 'Refund decision to check: verify and publish',
  deadline_unverified: 'Objection deadline not verified',
  deadline_short: 'Objection deadline is close',
  deadline_passed: 'Objection deadline appears to have passed',
  periods_check: 'Check the periods on the decision',
  figures_check: 'Check the fees and the payout amount',
  payout_options_check: 'Check the payout options for the client’s account',
  transfer_corrected: 'Law firm corrected a recorded transfer',
  preparation_check: 'Check the status of the payout',
  delay_update_due: 'Send the client an update on the payout',
  confirmation_pending: 'Publish the payment confirmation',
  summary_pending: 'Payment summary not saved',
  award_mismatch: 'Decision and payment do not match',
  newer_unchecked: 'Newer decision to check: the invitation waits for it',
  bank_change_hold: 'Bank change after signing: payout on hold',
  transfer_reported: 'Law firm reports a stopped transfer as sent',
  transfer_over_limit: 'Transfer refused: over the law firm’s daily limit',
  payment_returned: 'Payment came back: check it before it is sent again',
  confirmation_failed: 'Confirmation document not saved',
  assignment_stopped: 'Payment may belong to another case: payout stopped',
  wrong_payment_told: 'Tell the client: the payment was not theirs',
  return_to_sender: 'Paid twice by the sender: give the money back',
  fee_owed_back:
    'Fee was already transferred: correct the invoice / return the fee',
  email_stuck: 'Payout e-mail may not have reached the client',
};

/**
 * Who may complete a task that settles money, and then only with a note;
 * null: everyone who works on cases, the note is free.
 */
export function taskCapability(
  kind: string,
  /** A payment of its payout came back and is not settled. */
  returnOpen: boolean
): Capability | null {
  if (kind === 'fee_owed_back') return 'money.reassign';
  if (kind === 'transfer_over_limit') return 'payout_hold.release';
  return kind === 'return_to_sender' && returnOpen
    ? 'payout_hold.release'
    : null;
}

/** Shown in the platform only; no staff e-mail when they open. */
const PLATFORM_ONLY_TASKS: readonly PayoutTaskKind[] = [
  'email_stuck',
  'invite_payout_customer',
  'confirmation_failed',
  'bank_change_hold',
  'transfer_reported',
  'transfer_over_limit',
  'payment_returned',
];

/** Open while the state of the case calls for them (retireStateTasks). */
const STATE_TASK_KINDS: readonly PayoutTaskKind[] = [
  ...DEADLINE_TASK_KINDS,
  'ended_claim_payout',
  'invite_payout_customer',
  'preparation_check',
  'delay_update_due',
  'confirmation_pending',
  'summary_pending',
  'bank_change_hold',
  'newer_unchecked',
  // GPR only, see retireStateTasks.
  'no_signature',
  ...REFUND_TASK_KINDS,
];

interface Snapshot {
  claim: ClaimRow;
  /** For the links into the account (service-scope.ts). */
  linkQuery: string;
  manager: string | null;
  managerEmail: string | null;
  email: string | null;
  decision: DecisionRow | null;
  releases: ReleaseRow[];
  /** The client's transfer per release, across its parts. */
  transfers: Map<string, ClientTransfer>;
  plan: PlannerCase;
  /** Open releases whose figures are held for staff, with the reasons. */
  figureProblems: Map<string, string[]>;
  /** The plan once signing is on and what is missing for it is entered. */
  later: {
    plan: Pick<PlannerCase, 'signingPaused' | 'releases'>;
    waitsFor: string[];
  };
}

type PlannedEmail = Extract<PlannedAction, { kind: 'email' }>;

/** An e-mail to the client that a daily run sends. */
export interface DueMail {
  claimId: string;
  template: string;
  key: string;
}

/** What the daily run does about the clients; `previewDaily`. */
export interface DailyPreview {
  /** Sent by the run. */
  due: DueMail[];
  /** Due, but on hold: from before the update (older.ts). */
  held: DueMail[];
  /** Due as soon as what it waits for is there; on hold or not. */
  waiting: (DueMail & { waitsFor: string[]; held: boolean })[];
  /** Payouts on ended claims: a daily e-mail to staff until decided. */
  ended: { claimId: string; detail: string }[];
}

/** Its client is invited as soon as nothing else is in the way (GPR). */
const aboutToInvite = (plan: PlannerCase): boolean =>
  plan.gated &&
  plan.releases.some((r) => r.status === 'open' && r.matched && !r.invitedOn);

const isStopped = (r: Pick<ReleaseRow, 'status' | 'assignmentStoppedAt'>) =>
  r.status !== 'cancelled' && isStoppedByAssignment(r);

async function stoppedNow(claimId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled'),
        isNotNull(payoutReleases.assignmentStoppedAt)
      )
    )
    .limit(1);
  return !!row;
}

export class PayoutEmailService {
  /** Plan and execute for one case. Never throws. */
  static async run(
    claimId: string,
    now: Date = new Date(),
    /** The daily check: review invitations go out together, after it. */
    daily = false,
    /** Only the staff tasks: nothing is sent to the client now. */
    tasksOnly = false
  ): Promise<PlannedAction[]> {
    if (!tasksOnly) await PayoutCompletionService.sync(claimId, now);
    try {
      let snap = await this.snapshot(claimId, now);
      if (!snap) return [];
      // Every other run follows something a person did: not older any more.
      if (!daily && !tasksOnly && snap.plan.older) {
        await noteAction(claimId);
        snap.plan.older = null;
      }
      const held = !!snap.plan.older?.onHold;
      // The payment may belong to somebody else: the client hears nothing
      // and only the deadlines of the decision go on.
      const stopped =
        snap.plan.gated && snap.releases.some((r) => isStopped(r));
      // About to be invited (GPR): give the client a current review date.
      if (
        !stopped &&
        !held &&
        !tasksOnly &&
        snap.decision &&
        aboutToInvite(snap.plan) &&
        (await refreshReviewDate(snap.decision, snap.plan.today))
      )
        snap = (await this.snapshot(claimId, now)) ?? snap;
      const actions = planPayoutActions(snap.plan).filter(
        (a) => !((held || tasksOnly) && a.kind === 'email')
      );
      await this.retireStateTasks(claimId, actions, snap);
      await this.syncFigureTasks(snap);
      const thanks: PlannedAction[] = [];
      for (const a of actions) {
        if (
          stopped &&
          !(
            a.kind === 'task' &&
            (DEADLINE_TASK_KINDS as readonly string[]).includes(a.task)
          )
        )
          continue;
        try {
          if (a.kind === 'email' && a.unlessInvited) {
            thanks.push(a);
          } else if (a.kind === 'task') {
            // Deadline alerts are internal: the task notice goes to the
            // case owner or the ops mailbox, never to the law firm.
            const opened = await this.openTask(snap, a);
            if (a.task === 'ended_claim_payout' && !a.inAppOnly) {
              // Until staff decide or close the task.
              const [open] = await db
                .select({ id: payoutTasks.id })
                .from(payoutTasks)
                .where(
                  and(
                    eq(payoutTasks.dedupeKey, a.key),
                    eq(payoutTasks.status, 'open')
                  )
                )
                .limit(1);
              if (open) await alertEndedPayout(snap.claim, a.detail, now);
            }
            // The same task, but what is left to do can change: amounts
            // corrected, now waiting for a manager.
            if (!opened && a.task === 'award_mismatch')
              await db
                .update(payoutTasks)
                .set({ detail: a.detail })
                .where(
                  and(
                    eq(payoutTasks.dedupeKey, a.key),
                    eq(payoutTasks.status, 'open')
                  )
                );
            if (
              a.escalate &&
              (await RefundDocumentsService.markEscalated(a.key, a.detail))
            )
              await this.notifyTeamLead(snap, a, opened);
          } else await this.sendEmail(snap, a);
        } catch (error) {
          logger.error('Payout e-mails: action failed', {
            claimId,
            key: a.key,
            ...toErrorMeta(error),
          });
        }
      }
      if (!daily && !tasksOnly) await ReviewInvitationService.run(claimId, now);
      // After the invitation, and after the alerts it depends on.
      for (const a of thanks)
        if (
          a.kind === 'email' &&
          (await ReviewInvitationService.thankInstead(claimId, now))
        )
          await this.sendEmail(snap, a);
      if (!tasksOnly) await RefundConfirmationService.sync(claimId, now);
      // Alerts this run ended, escalated or described anew.
      await StaffTaskSources.payoutAlertsChanged(db, claimId);
      return actions;
    } catch (error) {
      logger.error('Payout e-mails: run failed', {
        claimId,
        ...toErrorMeta(error),
      });
      return [];
    }
  }

  /**
   * Task 110: the one invitation of a payout customer, on the press of a
   * button. Under the same checks and the same event key as the automatic
   * one, so nobody is invited twice. false: not due (any more), or not sent.
   */
  static async inviteByHand(
    claimId: string,
    /** The address staff saw; another one by now is not written to. */
    email: string,
    now: Date = new Date()
  ): Promise<boolean> {
    let snap = await this.snapshot(claimId, now);
    if (
      snap?.decision &&
      (await refreshReviewDate(snap.decision, snap.plan.today))
    )
      snap = await this.snapshot(claimId, now);
    if (!snap || snap.releases.some((r) => isStopped(r))) return false;
    if (snap.email?.toLowerCase() !== email.toLowerCase()) return false;
    const due = planPayoutActions(snap.plan).find(
      (a) => a.kind === 'task' && a.task === 'invite_payout_customer'
    );
    if (!due?.releaseId) return false;
    const sent = await this.sendEmail(snap, {
      kind: 'email',
      template: 'E1P',
      key: `E1:${due.releaseId}`,
      releaseId: due.releaseId,
      alsoKeys: snap.decision?.reviewOutcome ? [] : [`RI:${snap.decision!.id}`],
      marksInvitation: true,
    });
    // The task is over, whoever sent it.
    await this.run(claimId, now);
    return sent;
  }

  /** Daily timers: every case with payout activity not yet completed. */
  static async runDaily(now: Date = new Date()): Promise<{
    cases: number;
    emails: number;
    tasks: number;
  }> {
    const ids = await this.dailyCases();
    // Steps of a returned payment that a crash left open.
    const { ReturnedPaymentService } =
      await import('../payout-flow/returned-payments');
    await ReturnedPaymentService.settleAll().catch((error) =>
      logger.error('Returned payments: daily check failed', toErrorMeta(error))
    );
    let emails = 0;
    let tasks = 0;
    for (const id of ids) {
      const done = await this.run(id, now, true);
      emails += done.filter((a) => a.kind === 'email').length;
      tasks += done.filter((a) => a.kind === 'task').length;
    }
    emails += await ReviewInvitationService.runDue(now).catch((error) => {
      logger.error(
        'Review invitations: daily check failed',
        toErrorMeta(error)
      );
      return 0;
    });
    try {
      for (const { claim, ...stuck } of await stuckEmails(now))
        if (
          await this.openTask(
            { claim, managerEmail: null },
            { task: 'email_stuck', urgent: false, ...stuck }
          )
        )
          tasks += 1;
      await syncStuckBacklog(db, now);
    } catch (error) {
      logger.error('Payout e-mails: stuck check failed', toErrorMeta(error));
    }
    return { cases: ids.length, emails, tasks };
  }

  /**
   * What `runDaily` would do about clients at this moment, by the same plan
   * and the same checks. Writes nothing and sends nothing. Not in it: what
   * the run finds out only on the way (a failed send, an invoice made later
   * in the same job).
   */
  static async previewDaily(now: Date): Promise<DailyPreview> {
    const all: DailyPreview = { due: [], held: [], waiting: [], ended: [] };
    for (const id of await this.dailyCases()) {
      const one = await this.preview(id, now);
      all.due.push(...one.due);
      all.held.push(...one.held);
      all.waiting.push(...one.waiting);
      all.ended.push(...one.ended);
    }
    for (const claimId of await ReviewInvitationService.due(now))
      all.due.push({
        claimId,
        template: REVIEW_TEMPLATE,
        key: reviewInvitationKey(claimId),
      });
    return all;
  }

  private static async preview(
    claimId: string,
    now: Date
  ): Promise<DailyPreview> {
    const none: DailyPreview = { due: [], held: [], waiting: [], ended: [] };
    const snap = await this.snapshot(claimId, now);
    if (!snap) return none;
    if (snap.plan.gated && snap.releases.some((r) => isStopped(r))) return none;
    // As `run` leaves them before it plans.
    const completing = new Map(
      (await PayoutCompletionService.due(claimId, now)).map((c) => [
        c.release.id,
        !!c.completion,
      ])
    );
    const plan: PlannerCase = {
      ...snap.plan,
      decision:
        snap.plan.decision && snap.decision && aboutToInvite(snap.plan)
          ? {
              ...snap.plan.decision,
              reviewBy: freshReviewDate(snap.decision, snap.plan.today),
            }
          : snap.plan.decision,
    };
    const mails = async (over: Partial<PlannerCase>) => {
      const found: DueMail[] = [];
      const settled = new Set<string>();
      const c = { ...plan, ...over };
      for (const a of planPayoutActions({
        ...c,
        releases: c.releases.map((r) => ({
          ...r,
          completed: completing.get(r.id) ?? r.completed,
        })),
      })) {
        if (a.kind !== 'email' || !snap.email || settled.has(a.key)) continue;
        if (
          a.unlessInvited &&
          !(await ReviewInvitationService.thankInstead(claimId, now))
        )
          continue;
        if ((await this.prepare(snap, a)).missing.length) continue;
        for (const key of [a.key, ...a.alsoKeys]) settled.add(key);
        found.push({ claimId, template: a.template, key: a.key });
      }
      return found;
    };
    const due = await mails({});
    const later = snap.later.waitsFor.length
      ? (await mails(snap.later.plan)).filter(
          (m) => !due.some((d) => d.key === m.key)
        )
      : [];
    const held = !!plan.older?.onHold;
    return {
      due: held ? [] : due,
      held: held ? due : [],
      waiting: later.map((m) => ({
        ...m,
        waitsFor: snap.later.waitsFor,
        held,
      })),
      ended: planPayoutActions(plan).flatMap((a) =>
        a.kind === 'task' && a.task === 'ended_claim_payout' && !a.inAppOnly
          ? [{ claimId, detail: endedText(plan.endedCauses ?? []) }]
          : []
      ),
    };
  }

  /** The cases the daily run looks at. */
  private static async dailyCases(): Promise<string[]> {
    const fromDecisions = await db
      .selectDistinct({ claimId: payoutDecisions.claimId })
      .from(payoutDecisions);
    const fromReleases = await db
      .selectDistinct({ claimId: payoutReleases.claimId })
      .from(payoutReleases)
      .where(
        or(
          isNull(payoutReleases.receiptStatus),
          eq(payoutReleases.status, 'open')
        )
      );
    // Payments noted on a case before any credit was recorded.
    const noted = await db
      .select({ claimId: claimCase.id })
      .from(claimCase)
      .where(
        and(
          isNotNull(claimCase.fundsReceivedAt),
          isNull(claimCase.decisionReceivedAt),
          notInArray(claimCase.status, ['draft', 'rejected', 'completed'])
        )
      );
    // Our share can wait although the client confirmed the receipt.
    const withdrawn = await db
      .selectDistinct({ claimId: payoutLines.claimId })
      .from(payoutLines)
      .innerJoin(
        contractWithdrawals,
        eq(contractWithdrawals.claimId, payoutLines.claimId)
      )
      .where(eq(payoutLines.status, 'open'));
    return [
      ...new Set<string>(
        [...fromDecisions, ...fromReleases, ...noted, ...withdrawn].map(
          (r) => r.claimId
        )
      ),
    ];
  }

  // ---------------- snapshot ----------------

  static async snapshot(
    claimId: string,
    now: Date = new Date()
  ): Promise<Snapshot | null> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) return null;
    // Direct client submission: the payer pays the client, no escrow.
    if (isDirectDrvRefund(claim)) return null;
    const [cc] = await db
      .select({
        owner: claimCase.communicationOwner,
        ownerEmail: claimCase.communicationOwnerEmail,
        fundsReceivedAt: claimCase.fundsReceivedAt,
        decisionReceivedAt: claimCase.decisionReceivedAt,
      })
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .limit(1);
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, claim.userId))
      .limit(1);
    const decisions = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.claimId, claimId))
      .orderBy(desc(payoutDecisions.createdAt));
    const gated = readinessGated(claim);
    const latest = gated
      ? latestPublished(decisions)
      : (decisions.find((d) => d.publishedAt) ?? null);
    const pendingUpload = decisions.some(
      (d) => !d.publishedAt && d.source === 'client_upload'
    );
    // Recorded by staff, internal until checked: its deadline runs anyway.
    const internal =
      resolveCaseType(claim) === 'drv_refund'
        ? decisions.find((d) => !d.publishedAt && d.source === 'admin')
        : undefined;
    const releases = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId))
      .orderBy(asc(payoutReleases.createdAt));
    const published = gated ? clientDecision(decisions, releases) : latest;
    const lineRows = releases.length
      ? await db
          .select()
          .from(payoutLines)
          .where(
            inArray(
              payoutLines.payoutReleaseId,
              releases.map((r) => r.id)
            )
          )
      : [];
    const queuedIds = new Set(lineRows.map((l) => l.payoutReleaseId));
    const transfers = new Map<string, ClientTransfer>();
    for (const id of queuedIds) {
      const t = clientTransfer(
        lineRows.filter((l) => l.payoutReleaseId === id)
      );
      if (t) transfers.set(id, t);
    }
    const sentRows = await db
      .select({ key: payoutEmailLog.eventKey })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId));
    const atlaesIban = (await PayoutAccountsService.get('atlaes'))?.iban;
    const product = productOf(claim);
    const timers = (await OpsSettingsService.payoutTimers())[product];
    const today = todayBerlin(now);

    const { needsInvoice, releaseFigureProblems } =
      await import('../payout-flow');
    const figures = new Map<string, string[]>();
    for (const r of releases) {
      if (r.status !== 'open') continue;
      const problems = await releaseFigureProblems(r);
      if (problems.length) figures.set(r.id, problems);
    }

    const unchecked = gated ? await newerUncheckedDecision(claimId) : null;
    // Opened when the decision came in; then it needs no second task.
    const uploadTasks = new Set(
      unchecked
        ? (
            await db
              .select({ key: payoutTasks.dedupeKey })
              .from(payoutTasks)
              .where(
                and(
                  eq(payoutTasks.claimId, claimId),
                  eq(payoutTasks.kind, 'decision_upload'),
                  eq(payoutTasks.status, 'open')
                )
              )
          ).map((t: { key: string }) => t.key)
        : []
    );
    const closures = await OpsSettingsService.closures();
    const days = await OpsSettingsService.refundDocuments();
    const refundTasks = gated
      ? refundItems(
          refundCase({
            claimId,
            today,
            closures,
            days,
            decision: latest,
            releases,
            status: claim.status,
            fundsReceivedAt: cc?.fundsReceivedAt ?? null,
            decisionReceivedAt: cc?.decisionReceivedAt ?? null,
            uncheckedNewer: !!unchecked,
          })
        ).flatMap((item) => {
          // Of these only a payout that is held for a manager.
          if (
            ['draft', 'rejected'].includes(claim.status ?? '') &&
            !item.rematch
          )
            return [];
          const task = refundTask(item, caseReference(claim), days);
          return task
            ? [{ key: item.key, releaseId: item.releaseId, ...task }]
            : [];
        })
      : [];
    const confirmations = await PayoutConfirmationService.forReleases(
      releases.map((r) => r.id)
    );
    const summaries = new Map(
      (await PayoutSummaryService.live(releases.map((r) => r.id))).map((s) => [
        s.releaseId,
        s.status as 'pending' | 'ready' | 'failed',
      ])
    );
    // The queue's plan matters only while a signed payout waits in it.
    const waiting =
      gated &&
      releases.some(
        (r) => r.status === 'signed' && !transfers.get(r.id)?.completedOn
      );
    const forecast =
      waiting && claim.lawFirmId
        ? await (
            await import('../payout-queue')
          ).PayoutQueueService.forecastByRelease(claim.lawFirmId, today)
        : new Map<string, string>();

    const holds = await openHolds(
      releases.filter((r) => r.heldAt).map((r) => r.id),
      'bank_change'
    );
    /** The payout's own part of `signable`. */
    const calculated = (r: ReleaseRow) =>
      (!!r.invoiceNumber || !needsInvoice(r)) && !figures.has(r.id);
    const plannerReleases: PlannerRelease[] = releases.map((r) => {
      const hold = holds.get(r.id);
      return {
        id: r.id,
        status: r.status as PlannerRelease['status'],
        fundsRecordedOn: berlinDate(r.fundsRecordedAt) ?? r.valueDate,
        // A reopened payout starts the reminders again.
        invitedOn: berlinDate(r.reopenedAt ?? r.invitedAt),
        signable: !!(claim.lawFirmRef && atlaesIban) && calculated(r),
        matched: !!r.matchedAt && !rematchPending(r),
        uncheckedSinceMatch: arrivedAfterMatch(unchecked, r.matchedAt),
        uncheckedTask:
          !!unchecked &&
          !uploadTasks.has(`decision_upload:${unchecked.id}`) &&
          arrivedAfterMatch(unchecked, r.matchedAt)
            ? todayBerlin(unchecked.recordedAt)
            : null,
        decisionId: r.decisionId,
        route: (r.route as PlannerRelease['route']) ?? null,
        queued: queuedIds.has(r.id),
        // A split payment counts as sent once every part is.
        clientLinePaidOn: transfers.get(r.id)?.completedOn ?? null,
        onward: {
          transferDate: r.onwardTransferDate ?? null,
          hasReceipt: !!r.onwardReceiptDocumentId,
          expectedArrival:
            r.route === 'B' ? (r.expectedArrivalDate ?? null) : null,
        },
        expectedArrival:
          r.route === 'B' ? null : (r.expectedArrivalDate ?? null),
        receiptStatus:
          (r.receiptStatus as PlannerRelease['receiptStatus']) ?? null,
        receiptStatusOn: berlinDate(r.receiptStatusAt),
        signedOn: berlinDate(r.signedAt),
        confirmed: fullyConfirmed(
          r,
          transfers.get(r.id) ?? null,
          confirmations
        ),
        summary: summaries.get(r.id) ?? null,
        proofs: confirmations
          .filter((c) => c.releaseId === r.id && c.proof && c.publishedAt)
          .map((c) => c.id),
        forecastOn: forecast.get(r.id) ?? null,
        delayUpdateBy: activeDelay(r)?.updateBy ?? null,
        version: r.instructionVersion,
        completed: !!r.completedAt,
        oldReminders: r.oldReminders,
        hold: hold
          ? {
              step: holdStep(
                r,
                hold,
                executionStage(
                  r,
                  lineRows.filter((l) => l.payoutReleaseId === r.id)
                )
              ),
              since: todayBerlin(hold.placedAt),
              reported: hold.reason === REPORTED_HOLD,
            }
          : r.heldAt
            ? // A returned payment has its own task (returned-payments.ts).
              { step: null, since: todayBerlin(r.heldAt) }
            : null,
      };
    });

    const openRelease = releases.find((r) => r.status === 'open');
    // GPR: nobody is asked to sign on a rejected or withdrawn claim unless
    // a manager decided so.
    const ended = openRelease ? await endedCauses(claim, openRelease.id) : [];

    const dispatchByPortal =
      gated && (await OpsSettingsService.summitFxPortal()).enabled;
    const portalStopped: NonNullable<PlannerCase['portalStopped']> = [];
    if (dispatchByPortal)
      for (const r of releases)
        if (r.status === 'signed' && r.route === 'B' && !r.onwardTransferDate) {
          const causes = await endedCauses(claim, r.id);
          if (causes.length) portalStopped.push({ releaseId: r.id, causes });
        }

    // The law firm's own payments (SEPA, SWIFT, funding of the conversion,
    // and our share, also once the client is paid).
    const linesOf = (id: string) =>
      lineRows.filter((l) => l.payoutReleaseId === id);
    const stopped = await stoppedByWithdrawal(
      releases.filter(
        (r) =>
          r.status === 'signed' &&
          !portalStopped.some((p) => p.releaseId === r.id) &&
          isUnsent(r, linesOf(r.id))
      )
    );
    const withdrawnSigned = releases
      .filter((r) => stopped.has(r.id))
      .map((r) => ({
        releaseId: r.id,
        clientPaid: clientIsPaid(r, linesOf(r.id)),
      }));

    const contactPaused = isContactPaused(claim, today);
    const signingPaused = await OpsSettingsService.signingPaused();

    return {
      claim,
      linkQuery: await payoutLinkQuery(claim),
      manager: cc?.owner ?? null,
      managerEmail: cc?.ownerEmail ?? null,
      email: u?.email ?? null,
      decision: published,
      releases,
      transfers,
      figureProblems: figures,
      later: {
        plan: {
          signingPaused: ended.length > 0,
          releases: plannerReleases.map((r, i) => ({
            ...r,
            signable: calculated(releases[i]),
          })),
        },
        waitsFor: [
          ...(signingPaused ? ['signing is paused'] : []),
          ...(atlaesIban ? [] : ['the ATLAES account is missing']),
          ...(claim.lawFirmRef ? [] : ['the firm’s file number is missing']),
        ],
      },
      plan: {
        claimId,
        product,
        today,
        decision: published
          ? {
              id: published.id,
              atlaesReceivedAt:
                published.atlaesReceivedAt ?? published.receivedAt,
              reviewBy: published.clientReviewBy,
              reviewOutcome:
                (published.reviewOutcome as 'confirmed' | 'disputed' | null) ??
                null,
              formal:
                product === 'gpr' ? formalDeadline(published, today) : null,
            }
          : null,
        pendingUpload,
        unchecked: internal
          ? { id: internal.id, formal: formalDeadline(internal, today) }
          : null,
        // The open payout stays with an older one; this deadline runs too.
        later:
          latest && latest.id !== published?.id && !latest.reviewOutcome
            ? { id: latest.id, formal: formalDeadline(latest, today) }
            : null,
        releases: plannerReleases,
        payoutHold: !!claim.payoutHoldAt,
        signingPaused: signingPaused || ended.length > 0,
        endedCauses: ended,
        // A further award gets the usual invitation.
        invitedByHand: claim.payoutOnly && !openRelease?.previousReleaseId,
        contactPaused,
        decisionDirectToClient: !!claim.decisionDirectToClientAt,
        sent: new Set(sentRows.map((r) => r.key)),
        timers,
        gated,
        dispatchByPortal,
        portalStopped,
        withdrawnSigned,
        closed:
          claim.status === 'rejected' ||
          (claim.status === 'completed' &&
            !releases.some((r) => r.status !== 'cancelled')),
        closures,
        reviewInvitationsFrom: (await OpsSettingsService.reviewInvitation())
          .startsOn,
        refundTasks,
        older: await olderPayout(claimId),
      },
    };
  }

  // ---------------- tasks ----------------

  /**
   * These tasks end when the case no longer calls for them (deadline
   * verified, newer decision, payment sent, confirmation published). The
   * key is freed, so the same state alerts again if it comes back.
   */
  private static async retireStateTasks(
    claimId: string,
    actions: PlannedAction[],
    snap: Snapshot
  ): Promise<void> {
    const decisionOnFile = !!snap.decision;
    const current = new Set(
      actions.flatMap((a) =>
        a.kind === 'task' && STATE_TASK_KINDS.includes(a.task) ? [a.key] : []
      )
    );
    const rows = await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          inArray(payoutTasks.kind, [...STATE_TASK_KINDS]),
          notLike(payoutTasks.dedupeKey, 'retired:%')
        )
      );
    for (const row of rows) {
      if (current.has(row.dedupeKey)) continue;
      // CompanyPension keeps this one until staff close it.
      // Closed by staff it stays closed: one follow-up per instruction.
      if (
        row.kind === 'no_signature' &&
        (!snap.plan.gated || row.status !== 'open')
      )
        continue;
      // Opened by the client ("I have not received it"), not by the
      // planner: over when a decision is on file.
      if (!decisionOnFile && row.dedupeKey.startsWith('decision_not_received:'))
        continue;
      await db
        .update(payoutTasks)
        .set({
          dedupeKey: `retired:${row.id}`,
          ...(row.status === 'open'
            ? {
                status: 'done',
                resolvedAt: new Date(),
                resolutionNote: 'No longer applies',
              }
            : {}),
        })
        .where(eq(payoutTasks.id, row.id));
    }
  }

  /**
   * Spec v1.5 screen 2: figures that do not add up are kept from the
   * client until staff resolve them. One task per release; it closes, and
   * can open again, with the state of the figures.
   */
  private static async syncFigureTasks(snap: Snapshot): Promise<void> {
    try {
      const open = await db
        .select({
          id: payoutTasks.id,
          key: payoutTasks.dedupeKey,
          status: payoutTasks.status,
        })
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.claimId, snap.claim.id),
            eq(payoutTasks.kind, 'figures_check'),
            notLike(payoutTasks.dedupeKey, 'retired:%')
          )
        );
      const held = new Set(
        [...snap.figureProblems.keys()].map((id) => `figures_check:${id}`)
      );
      for (const row of open) {
        if (held.has(row.key)) continue;
        await db
          .update(payoutTasks)
          .set({
            dedupeKey: `retired:${row.id}`,
            ...(row.status === 'open'
              ? {
                  status: 'done',
                  resolvedAt: new Date(),
                  resolutionNote: 'The figures add up',
                }
              : {}),
          })
          .where(eq(payoutTasks.id, row.id));
      }
      for (const [releaseId, problems] of snap.figureProblems)
        await this.openTask(snap, {
          task: 'figures_check',
          key: `figures_check:${releaseId}`,
          releaseId,
          urgent: true,
          detail: `${problems.join(' ')} The client sees no amounts and cannot sign until this is corrected. Check the invoice and the recorded funds; if the funds were recorded wrongly, cancel the release and record them again.`,
        });
    } catch (error) {
      logger.error('Payout e-mails: figures check failed', {
        claimId: snap.claim.id,
        ...toErrorMeta(error),
      });
    }
  }

  /** Escalation of a missing refund document; the task stays the same. */
  private static async notifyTeamLead(
    snap: Pick<Snapshot, 'claim' | 'managerEmail'>,
    a: Extract<PlannedAction, { kind: 'task' }>,
    justOpened: boolean
  ): Promise<void> {
    const { teamLead } = await OpsSettingsService.refundDocuments();
    // The mail goes out also when the task could not be handed over.
    const owner = await escalateTask(a.key).catch((error) => {
      logger.error('Payout: escalated task kept its owner', {
        key: a.key,
        ...toErrorMeta(error),
      });
      return null;
    });
    const to = owner?.email ?? teamLead?.email ?? null;
    // Found late: the same mailbox has just had the notice.
    if (justOpened && to === (snap.managerEmail || null)) return;
    const sent = await sendTaskNoticeEmail({
      to,
      subject: `Escalated: ${a.title ?? PAYOUT_TASK_LABELS[a.task]}`,
      lines: [a.detail],
      caseUrl: adminClaimUrl(snap.claim.id),
    }).catch(() => false);
    if (!sent)
      logger.error('Payout: escalation notice not delivered', { key: a.key });
  }

  /** Open an admin task once per dedupe key; notify ops on creation. */
  static async openTask(
    snap: Pick<Snapshot, 'claim' | 'managerEmail'>,
    a: {
      task: PayoutTaskKind;
      key: string;
      releaseId: string | null;
      urgent: boolean;
      detail: string;
      title?: string;
      /** Shown in the platform only, without the notice to ops. */
      inAppOnly?: boolean;
    }
  ): Promise<boolean> {
    const [row] = await db
      .insert(payoutTasks)
      .values({
        claimId: snap.claim.id,
        releaseId: a.releaseId,
        kind: a.task,
        dedupeKey: a.key,
        urgent: a.urgent,
        detail: a.detail,
      })
      .onConflictDoNothing({ target: payoutTasks.dedupeKey })
      .returning();
    if (!row) return false;
    await StaffTaskSources.payoutAlertOpened(
      db,
      row,
      PAYOUT_TASK_LABELS[a.task]
    );
    // Ops get their own mail for these, every day (alertEndedPayout).
    if (a.task === 'ended_claim_payout' || a.inAppOnly) return true;
    if (PLATFORM_ONLY_TASKS.includes(a.task)) return true;
    const name =
      [snap.claim.firstName, snap.claim.lastName].filter(Boolean).join(' ') ||
      snap.claim.id.slice(0, 8);
    await sendTaskNoticeEmail({
      to: snap.managerEmail,
      subject: `${a.urgent ? 'Urgent: ' : ''}${a.title ?? `${PAYOUT_TASK_LABELS[a.task]} — ${name}`}`,
      lines: [a.detail],
      caseUrl: adminClaimUrl(snap.claim.id),
    }).catch(() => false);
    return true;
  }

  // ---------------- e-mails ----------------

  /** What the e-mail says, and what is missing for it. Reads only. */
  private static async prepare(snap: Snapshot, a: PlannedEmail) {
    const { claim } = snap;
    const product = snap.plan.product;
    const release = a.releaseId
      ? (snap.releases.find((r) => r.id === a.releaseId) ?? null)
      : (snap.releases.find((r) => r.status === 'open') ?? null);
    const sender =
      product === 'gpr'
        ? senderIdentity(
            product,
            snap.manager,
            await OpsSettingsService.payoutSigner()
          )
        : senderIdentity(product, snap.manager);
    const reviews =
      a.template === 'E5'
        ? (await OpsSettingsService.payoutReviews())[product]
        : null;
    // Review invitation only where destinations are configured.
    const inviteReview =
      !!a.inviteReview &&
      !!reviews &&
      (reviews.links.length > 0 || !!reviews.trustpilotBcc) &&
      !(product === 'gpr' && (await ReviewInvitationService.refuses(claim.id)));
    const vars = this.vars(snap, a, release, sender.hasManager, {
      inviteReview,
      reviewLinks: reviews?.links ?? [],
      trustpilotInvite: inviteReview && !!reviews?.trustpilotBcc,
    });
    return {
      release,
      sender,
      reviews,
      inviteReview,
      vars,
      missing: missingFields(a.template, vars),
    };
  }

  private static async sendEmail(
    snap: Snapshot,
    a: PlannedEmail
  ): Promise<boolean> {
    const { claim } = snap;
    if (!snap.email) return false;
    const product = snap.plan.product;
    const { release, sender, reviews, inviteReview, vars, missing } =
      await this.prepare(snap, a);
    let attachments: RawMailAttachment[] = [];
    if (a.template === 'E4B' && release?.onwardReceiptDocumentId) {
      const file = await this.receiptAttachment(
        claim.id,
        release.onwardReceiptDocumentId
      );
      if (file) attachments = [file];
      else missing.push('transfer receipt');
    }
    if (missing.length) {
      await this.openTask(snap, {
        task: 'email_fields_missing',
        key: `fields:${a.key}`,
        releaseId: a.releaseId,
        urgent: false,
        detail: `${a.template} was not sent: ${missing.join(', ')} missing. Complete the record; the e-mail goes out on the next run.`,
      });
      return false;
    }

    // Stopped since this run read the case.
    if (snap.plan.gated && (await stoppedNow(claim.id))) return false;

    // Claim the event key before sending: a parallel run or a repeated
    // event finds it taken.
    const [claimed] = await db
      .insert(payoutEmailLog)
      .values({
        claimId: claim.id,
        releaseId: a.releaseId,
        template: a.template,
        eventKey: a.key,
        templateVersion: PAYOUT_TEMPLATE_VERSION,
        recipient: snap.email,
        bcc: inviteReview ? (reviews?.trustpilotBcc ?? null) : null,
      })
      .onConflictDoNothing({ target: payoutEmailLog.eventKey })
      .returning({ id: payoutEmailLog.id });
    if (!claimed) return false;

    const parts = payoutEmail(a.template, vars);
    const content = {
      subject: parts.subject,
      preheader: parts.preheader,
      blocks: parts.blocks,
      closing: '',
      signature: '',
      signer: parts.ownSignoff ? null : sender.signer,
      brand: PRODUCT_FIELDS[product].brand,
    };
    const ok = await sendRawPayoutEmail({
      fromName: sender.fromName,
      to: snap.email,
      bcc: inviteReview ? (reviews?.trustpilotBcc ?? null) : null,
      replyTo: clientReplyTo(snap.managerEmail, mailBrandForClaim(snap.claim)),
      subject: parts.subject,
      html: renderPayoutEmailHtml(content),
      text: renderPayoutEmailText(content),
      attachments,
    });
    if (!ok) {
      // Free the key so the next run retries.
      await db.delete(payoutEmailLog).where(eq(payoutEmailLog.id, claimed.id));
      return false;
    }
    const now = new Date();
    await db
      .update(payoutEmailLog)
      .set({ status: 'sent', sentAt: now })
      .where(eq(payoutEmailLog.id, claimed.id));
    const markers = inviteReview
      ? a.alsoKeys
      : a.alsoKeys.filter((k) => !k.startsWith('REVIEWINV:'));
    if (markers.length) {
      await db
        .insert(payoutEmailLog)
        .values(
          markers.map((k) => ({
            claimId: claim.id,
            releaseId: a.releaseId,
            template: 'mark',
            eventKey: k,
            templateVersion: PAYOUT_TEMPLATE_VERSION,
            recipient: snap.email!,
            status: 'settled',
            sentAt: now,
          }))
        )
        .onConflictDoNothing({ target: payoutEmailLog.eventKey });
    }
    if (a.marksInvitation && release && !release.invitedAt) {
      await db
        .update(payoutReleases)
        .set({ invitedAt: now, updatedAt: now })
        .where(eq(payoutReleases.id, release.id));
    }
    // Spec v1.5: the regular CS updates ran until now; the payout e-mails
    // take over from the invitation.
    if (a.marksInvitation && snap.plan.gated) {
      try {
        const { ClientUpdatesService } = await import('../client-updates');
        await ClientUpdatesService.onPayoutInvited(claim.id, now);
      } catch (error) {
        logger.error('Payout e-mails: client-update stop failed', {
          claimId: claim.id,
          ...toErrorMeta(error),
        });
      }
    }
    return true;
  }

  private static vars(
    snap: Snapshot,
    a: Extract<PlannedAction, { kind: 'email' }>,
    release: ReleaseRow | null,
    hasManager: boolean,
    e5: Pick<
      PayoutEmailVars,
      'inviteReview' | 'reviewLinks' | 'trustpilotInvite'
    >
  ): PayoutEmailVars {
    const { claim, decision } = snap;
    const base = accountBase();
    // The account can hold another claim: the link names this one.
    const own = snap.linkQuery;
    const sent = release ? snap.transfers.get(release.id) : undefined;
    const account = (release?.account as PayoutAccount | null) ?? null;
    const delay = release ? activeDelay(release) : null;
    const sentOn =
      release?.route === 'B' ? release.onwardTransferDate : sent?.completedOn;
    return {
      product: snap.plan.product,
      firstName: claim.firstName || 'there',
      amountReceived: release
        ? formatMoney(Number(release.amountReceivedEur))
        : undefined,
      reviewDeadline:
        decision && !a.reviewOverdue
          ? formatLongDate(decision.clientReviewBy)
          : null,
      links: {
        review: `${base}/payout/review${own}`,
        payout: `${base}/payout/release${own}`,
        decisionUpload: `${base}/payout/decision${own}`,
        receipt: `${base}/payout/receipt${own}`,
      },
      hasManager,
      amountSent: sent ? formatMoney(sent.total) : undefined,
      transferDate: sent?.completedOn
        ? formatLongDate(sent.completedOn)
        : undefined,
      bankName: account?.bank || null,
      accountEnding: accountEnding(account),
      finalAmount:
        release?.onwardAmount && release.onwardCurrency
          ? formatMoney(Number(release.onwardAmount), release.onwardCurrency)
          : undefined,
      onwardTransferDate: release?.onwardTransferDate
        ? formatLongDate(release.onwardTransferDate)
        : undefined,
      // v1.6 §3: an estimate that has already passed is left out.
      expectedArrival:
        release?.expectedArrivalDate &&
        (a.template !== 'E4S' || release.expectedArrivalDate >= snap.plan.today)
          ? formatLongDate(release.expectedArrivalDate)
          : undefined,
      delay: delay
        ? { reason: delay.reason, updateBy: formatLongDate(delay.updateBy) }
        : null,
      sentOn: sentOn ? formatLongDate(sentOn) : undefined,
      transferKind:
        release?.route === 'B'
          ? 'fx'
          : release?.route === 'C'
            ? 'swift'
            : 'sepa',
      splitTransfer: release?.route !== 'B' && (sent?.parts.length ?? 0) > 1,
      receiptConfirmed: release?.receiptStatus === 'confirmed',
      reviewDone: !!a.reviewDone,
      additional: !!release && isAdditionalRefund(release),
      ...e5,
    };
  }

  /** The receipt stored on this case (a file of another case never). */
  private static async receiptAttachment(
    claimId: string,
    documentId: string
  ): Promise<RawMailAttachment | null> {
    const [doc] = await db
      .select()
      .from(documents)
      .innerJoin(claimsTable, eq(claimsTable.userId, documents.userId))
      .where(and(eq(documents.id, documentId), eq(claimsTable.id, claimId)))
      .limit(1);
    if (!doc) return null;
    try {
      return {
        fileName: doc.documents.fileName,
        contentType: doc.documents.fileType,
        bytes: await downloadFile(doc.documents.s3Key),
      };
    } catch (error) {
      logger.error('Payout e-mails: receipt download failed', {
        claimId,
        ...toErrorMeta(error),
      });
      return null;
    }
  }

  // ---------------- admin views ----------------

  static async log(claimId: string) {
    return db
      .select()
      .from(payoutEmailLog)
      .where(
        and(
          eq(payoutEmailLog.claimId, claimId),
          sql`${payoutEmailLog.template} <> 'mark'`
        )
      )
      .orderBy(desc(payoutEmailLog.createdAt));
  }

  static async tasks(filter: { claimId?: string; open?: boolean } = {}) {
    const where = and(
      filter.claimId ? eq(payoutTasks.claimId, filter.claimId) : undefined,
      filter.open ? eq(payoutTasks.status, 'open') : undefined
    );
    return db
      .select({
        task: payoutTasks,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
      })
      .from(payoutTasks)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutTasks.claimId))
      .where(where)
      .orderBy(desc(payoutTasks.urgent), asc(payoutTasks.createdAt));
  }

  static async resolveTask(
    taskId: string,
    actorId: string,
    note: string | null
  ): Promise<boolean> {
    const { ReturnedPaymentService } =
      await import('../payout-flow/returned-payments');
    const done = await db.transaction(async (tx: any) => {
      const mine = and(
        eq(payoutTasks.id, taskId),
        eq(payoutTasks.status, 'open')
      );
      const [task] = await tx.select().from(payoutTasks).where(mine);
      if (!task) return null;
      if (
        task.kind === 'fee_owed_back' ||
        task.kind === 'transfer_over_limit'
      ) {
        const needs = taskCapability(task.kind, false)!;
        const { PayoutFlowError } = await import('../payout-flow');
        if (!(await StaffRolesService.staffCan(actorId, needs)))
          throw new PayoutFlowError(
            forbiddenMessage(needs),
            403,
            'manager_only'
          );
        if (!note?.trim())
          throw new PayoutFlowError(
            task.kind === 'fee_owed_back'
              ? 'Enter how the invoice was corrected and how the fee goes back.'
              : 'Enter what the law firm said about the transfer.',
            400,
            'reason_required'
          );
      }
      // The sender has the money back: a return that is open on this payout
      // ends with the task. Its locks come before the task's row.
      const returnId =
        task.kind === 'return_to_sender' && task.releaseId
          ? await ReturnedPaymentService.toSender(
              tx,
              task.claimId,
              task.releaseId,
              note,
              { id: actorId }
            )
          : null;
      const [row] = await tx
        .update(payoutTasks)
        .set({
          status: 'done',
          resolvedAt: new Date(),
          resolvedBy: actorId,
          resolutionNote: note,
        })
        .where(mine)
        .returning({ claimId: payoutTasks.claimId });
      if (!row) {
        // Closed meanwhile, perhaps because a manager decided differently.
        if (returnId) {
          const { PayoutFlowError } = await import('../payout-flow');
          throw new PayoutFlowError('Task not open', 409);
        }
        return null;
      }
      return { claimId: row.claimId as string, returnId };
    });
    if (!done) return false;
    await StaffTaskSources.payoutAlertsChanged(db, done.claimId);
    if (done.returnId) await ReturnedPaymentService.settle(done.returnId);
    return true;
  }
}
