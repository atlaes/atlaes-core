/**
 * Eligibility of a GPR claim after the order (launch handover v1.2 ch. 03).
 * Case managers ask for a review; who has `claims.decide` finds the claim
 * eligible, eligible later, or closes it, and can open it again. Closing
 * keeps order, evidence and history. Nothing here writes to the client or
 * to the law firm.
 *
 * Technically a closed claim has the status 'rejected', so everything that
 * stops for it (releases, client updates, payouts, closed-case access) does.
 * The decision says which closing it is; a withdrawal by the client is
 * another thing (services/contract-withdrawal.ts).
 */

import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../drizzle/schema/claims';
import {
  eligibilityDecisions as decisions,
  type EligibilityKind,
} from '../drizzle/schema/eligibility-decisions';
import { internalReviews } from '../drizzle/schema/internal-reviews';
import { auditLogs } from '../drizzle/schema/shared';
import { can, forbiddenMessage } from '../utils/staff-roles';
import { taskDueDate, type TaskViewer } from '../utils/staff-tasks';
import { ClaimsApplicationService } from './claims-application';
import { claimCase } from './client-updates/case-columns';
import { claimEndings } from './client-updates/ended-by';
import { unexplainedRejection } from './drv-rejections/lookup';
import { ClosedCasesService } from './closed-cases';
import { holdBackFromFirm } from './firm-stop';
import {
  identityWaitingUntil,
  windowForNewDate,
} from './identity-window/state';
import { syncSignatureTask } from './identity-signature-task';
import { LawFirmService } from './law-firm';
import { OpsSettingsService } from './ops-settings';
import {
  addDaysIso,
  isIsoDate,
  todayBerlin,
  type IsoDate,
} from './payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from './staff-tasks';
import { StaffTaskSources } from './staff-tasks/sources';
import { InternalReviewsService } from './staff-tasks/internal-reviews';
import { eligibleOwner, insertTask } from './staff-tasks/store';

/** What of the application has already left ATLAES. */
export type FilingState = 'not_released' | 'released' | 'downloaded' | 'posted';

/** In the hands of the firm or the office: it cannot be called back. */
const cannotRecall = (s: FilingState) => s === 'downloaded' || s === 'posted';

export interface EligibilityEntry {
  id: string;
  kind: EligibilityKind;
  reason: string;
  nextAction: string | null;
  earliestFilingDate: IsoDate | null;
  by: TaskPerson | null;
  at: string;
}

export interface EligibilityState {
  claimId: string;
  /** What the admin shows for the claim, null for an ordinary open one. */
  label:
    | 'Waiting for eligibility'
    | 'Closed – Ineligible'
    | 'Rejected by pension office'
    | 'Withdrawn by customer'
    | null;
  /** Earliest filing date while waiting. */
  waitingUntil: IsoDate | null;
  /** A review was asked for and not decided yet. */
  openRequest: EligibilityEntry | null;
  filingState: FilingState;
  entries: EligibilityEntry[];
  allowed: {
    request: boolean;
    decide: boolean;
    closeOfficeRejection: boolean;
    reopen: boolean;
  };
}

type ClaimRow = typeof claimsTable.$inferSelect;

const OPEN = ['submitted', 'processing'];
const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const needed = (value: string | null | undefined, message: string) => {
  const v = value?.trim();
  if (!v) throw invalid(message);
  return v;
};

function filingStateOf(c: ClaimRow): FilingState {
  if (c.lawFirmSubmittedAt || c.submissionDispatchedAt) return 'posted';
  if (c.lawFirmDownloadedAt) return 'downloaded';
  return c.lawFirmReleasedAt || c.directPackReleasedAt
    ? 'released'
    : 'not_released';
}

async function gprClaim(claimId: string): Promise<ClaimRow> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw invalid('Eligibility reviews are for GPR claims only', 'not_gpr');
  return claim;
}

function mustDecide(actor: TaskViewer): void {
  if (!can(actor.role, 'claims.decide'))
    throw new StaffTaskError(
      forbiddenMessage('claims.decide'),
      403,
      'role_forbidden'
    );
}

function mustBeOpen(claim: ClaimRow): void {
  if (!OPEN.includes(claim.status ?? ''))
    throw conflict('This claim is not open. Reload the page.', 'not_open');
}

/**
 * The client ended it: the stored stop reason, a withdrawal, or the row of
 * the closing itself. Later rows with the state 'rejected' are only edits of
 * the closed claim and say nothing about who closed it.
 */
async function stoppedByClient(claim: ClaimRow): Promise<boolean> {
  const [row] = await db
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claim.id))
    .limit(1);
  if (row && (await claimEndings([row])).get(claim.id) === 'stopped')
    return true;
  const [closing] = await db
    .select({ metadata: claimWorkflowStates.metadata })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claim.id),
        eq(claimWorkflowStates.state, 'rejected'),
        sql`${claimWorkflowStates.previousState} is distinct from 'rejected'`
      )
    )
    .orderBy(desc(claimWorkflowStates.createdAt))
    .limit(1);
  return (
    (closing?.metadata as { action?: string } | null)?.action === 'confirm_stop'
  );
}

/** What the person decided on is no longer true. */
function refuseStale(shown: FilingState, now: FilingState): void {
  if (shown === now || !cannotRecall(now)) return;
  throw conflict(
    now === 'posted'
      ? 'The application was posted in the meantime. Reload and check again.'
      : 'The law firm downloaded the pack in the meantime. Reload and check again.',
    'filing_state_changed'
  );
}

/** Locks the claim; nobody decided, downloaded or posted since it was read. */
async function lockUnchanged(tx: any, claim: ClaimRow): Promise<void> {
  const [now]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claim.id))
    .for('update');
  if (now?.status !== claim.status)
    throw conflict(
      'The claim changed at the same moment. Reload the page.',
      'changed'
    );
  refuseStale(filingStateOf(claim), filingStateOf(now));
}

/** After the save: tells ATLAES, never the firm. */
async function tellOps(
  claim: ClaimRow,
  held: Awaited<ReturnType<typeof holdBackFromFirm>>
): Promise<void> {
  if (held !== 'none' && claim.lawFirmReleasedAt)
    await LawFirmService.notifyOpsOfCaseUpdate(
      claim,
      held === 'stopped' ? 'stopped' : 'paused'
    );
}

const ANSWERS: Record<'eligible' | 'eligible_later' | 'closed', string> = {
  eligible: 'Eligible: continue with the claim.',
  eligible_later: 'Eligible later: the claim waits.',
  closed: 'Cannot proceed: the claim is closed.',
};

export class EligibilityDecisionsService {
  static async state(
    claimId: string,
    viewer: TaskViewer
  ): Promise<EligibilityState> {
    const claim = await gprClaim(claimId);
    const rows = await db
      .select()
      .from(decisions)
      .where(eq(decisions.claimId, claimId))
      .orderBy(desc(decisions.createdAt));
    const who = await people(rows.map((r) => r.decidedBy));
    const entries = rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      reason: r.reason,
      nextAction: r.nextAction,
      earliestFilingDate: r.earliestFilingDate,
      by: r.decidedBy ? (who.get(r.decidedBy) ?? null) : null,
      at: r.createdAt.toISOString(),
    }));
    const ended =
      (await LawFirmService.endedStates([claimId])).get(claimId) ?? null;
    const open = OPEN.includes(claim.status ?? '') && !ended;
    const decided = entries.find((e) => e.kind !== 'requested');
    const waiting =
      open &&
      filingStateOf(claim) !== 'posted' &&
      (!!(await this.waitingUntilDate(claim)) ||
        !!(await identityWaitingUntil(claim)));
    const byClient =
      ended === 'withdrawn' ||
      (claim.status === 'rejected' && (await stoppedByClient(claim)));
    const label = byClient
      ? 'Withdrawn by customer'
      : claim.status === 'rejected' && decided?.kind === 'closed_ineligible'
        ? 'Closed – Ineligible'
        : claim.status === 'rejected' &&
            decided?.kind === 'closed_office_rejection'
          ? 'Rejected by pension office'
          : waiting
            ? 'Waiting for eligibility'
            : null;
    const filingState = filingStateOf(claim);
    const decide = can(viewer.role, 'claims.decide');
    return {
      claimId,
      label,
      waitingUntil: waiting ? claim.fileFrom : null,
      openRequest: open && entries[0]?.kind === 'requested' ? entries[0] : null,
      filingState,
      entries,
      allowed: {
        request: open && can(viewer.role, 'cases.work'),
        decide: open && decide,
        closeOfficeRejection: open && decide && filingState === 'posted',
        reopen: claim.status === 'rejected' && !byClient && decide,
      },
    };
  }

  /** Filing date a claim decided "eligible later" waits for, or null. */
  static async waitingUntilDate(claim: {
    id: string;
    fileFrom: string | null;
  }): Promise<IsoDate | null> {
    if (!claim.fileFrom || claim.fileFrom <= todayBerlin()) return null;
    const [last] = await db
      .select({ kind: decisions.kind })
      .from(decisions)
      .where(
        and(eq(decisions.claimId, claim.id), ne(decisions.kind, 'requested'))
      )
      .orderBy(desc(decisions.createdAt))
      .limit(1);
    return last?.kind === 'eligible_later' ? claim.fileFrom : null;
  }

  /** "Request eligibility review": an internal review to a manager. */
  static async request(
    claimId: string,
    input: {
      finding: string;
      reviewerId?: string | null;
      requestId?: string | null;
    },
    actor: TaskViewer
  ): Promise<EligibilityState> {
    const claim = await gprClaim(claimId);
    mustBeOpen(claim);
    const reason = needed(input.finding, 'Say what speaks against the claim');
    const state = await this.state(claimId, actor);
    if (state.openRequest)
      throw conflict(
        'An eligibility review is already open for this claim.',
        'already_requested'
      );
    const review = await InternalReviewsService.ask(
      claimId,
      {
        question: `Eligibility review: ${reason}`,
        reviewerId: input.reviewerId,
        requestId: input.requestId,
      },
      actor
    );
    await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, claim);
      const [known] = await tx
        .select({ id: decisions.id })
        .from(decisions)
        .where(eq(decisions.reviewId, review.id))
        .limit(1);
      if (!known)
        await this.record(tx, actor, {
          claimId,
          kind: 'requested',
          reason,
          reviewId: review.id,
        });
    });
    return this.state(claimId, actor);
  }

  static async decide(
    claimId: string,
    input: {
      outcome:
        | 'eligible'
        | 'eligible_later'
        | 'closed_ineligible'
        | 'closed_office_rejection';
      reason: string;
      earliestFilingDate?: IsoDate | null;
      /** The person saw that this closes the claim. */
      confirmed?: boolean;
      /** What the page showed; another state since is refused. */
      filingState?: FilingState | null;
    },
    actor: TaskViewer
  ): Promise<EligibilityState> {
    mustDecide(actor);
    const claim = await gprClaim(claimId);
    mustBeOpen(claim);
    if (
      (await LawFirmService.endedStates([claimId])).get(claimId) === 'withdrawn'
    )
      throw conflict('The client has withdrawn this claim.', 'withdrawn');
    const reason = needed(input.reason, 'Write the reason');
    const filingState = filingStateOf(claim);
    if (input.outcome !== 'eligible' && input.filingState)
      refuseStale(input.filingState, filingState);
    if (input.outcome === 'eligible') {
      await db.transaction(async (tx: any) => {
        await lockUnchanged(tx, claim);
        await this.record(tx, actor, { claimId, kind: 'eligible', reason });
        await this.settleReviews(tx, claimId, ANSWERS.eligible, reason, actor);
      });
    } else if (input.outcome === 'eligible_later') {
      await this.waitUntil(claim, input.earliestFilingDate, reason, actor);
    } else {
      if (!input.confirmed)
        throw invalid('Confirm that the claim is closed', 'not_confirmed');
      if (
        input.outcome === 'closed_office_rejection' &&
        (await unexplainedRejection(claimId))
      )
        throw conflict(
          'Send the explanation of the rejection to the client first (“DRV rejection” on the claim).',
          'rejection_not_explained'
        );
      if (
        input.outcome === 'closed_office_rejection' &&
        filingState !== 'posted'
      )
        throw conflict(
          'The application was not posted yet, so the pension office cannot have rejected it.',
          'not_posted'
        );
      await ClaimsApplicationService.updateClaimStatus(
        claimId,
        'rejected',
        actor.id,
        reason,
        {
          from: OPEN,
          metadata: { closing: input.outcome },
          before: async (tx: any) => {
            await lockUnchanged(tx, claim);
            await this.record(tx, actor, {
              claimId,
              kind: input.outcome,
              reason,
              previousStatus: claim.status,
              filingState,
            });
            await this.settleReviews(
              tx,
              claimId,
              ANSWERS.closed,
              reason,
              actor
            );
          },
        }
      );
    }
    return this.state(claimId, actor);
  }

  /** Eligible later: the claim stays open and is not filed before the date. */
  private static async waitUntil(
    claim: ClaimRow,
    date: IsoDate | null | undefined,
    reason: string,
    actor: TaskViewer
  ): Promise<void> {
    if (!date || !isIsoDate(date))
      throw invalid('Enter the earliest filing date (YYYY-MM-DD)');
    if (date <= todayBerlin())
      throw invalid('The earliest filing date must be in the future');
    if (filingStateOf(claim) === 'posted')
      throw conflict(
        'The application was already posted, so it cannot wait any more.',
        'posted'
      );
    const held = await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, claim);
      const result = await holdBackFromFirm(tx, claim.id, {
        reason: 'waiting for eligibility',
        actorId: actor.id,
      });
      const now = new Date();
      await tx
        .update(claimsTable)
        .set({
          fileFrom: date,
          // "Anything changed?" is asked again before the new date.
          fileFromConfirmSentAt: null,
          directPackReleasedAt: null,
          directPackReleasedBy: null,
          // On the date it is released like any other claim: only after a
          // new ATLAES check.
          ...(claim.handlingRoute !== 'direct' &&
          claim.reviewStatus === 'approved'
            ? {
                reviewStatus: 'pending',
                reviewStatusAt: now,
                reviewApprovedBy: null,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claim.id));
      await windowForNewDate(claim, date, tx);
      await tx.insert(claimWorkflowStates).values({
        claimId: claim.id,
        state: claim.workflowState ?? claim.status ?? 'submitted',
        previousState: claim.workflowState ?? claim.status ?? 'submitted',
        triggeredBy: 'admin',
        metadata: {
          action: 'review_file_from_set',
          fileFrom: date,
          previous: claim.fileFrom ?? null,
        },
      });
      await this.record(tx, actor, {
        claimId: claim.id,
        kind: 'eligible_later',
        reason,
        earliestFilingDate: date,
        filingState: filingStateOf(claim),
      });
      await this.settleReviews(
        tx,
        claim.id,
        `${ANSWERS.eligible_later} Earliest filing date: ${date}.`,
        reason,
        actor
      );
      await StaffTaskSources.reviewChanged(tx, claim.id, {
        actorId: actor.id,
        reason: 'Checked again before the filing date',
      });
      return result;
    });
    await tellOps(claim, held);
  }

  /**
   * Opens a closed claim again, with its history. Nothing goes on by
   * itself: the ATLAES check starts again and the next action is a task.
   */
  static async reopen(
    claimId: string,
    input: { reason: string; nextAction: string },
    actor: TaskViewer
  ): Promise<EligibilityState> {
    mustDecide(actor);
    const reason = needed(input.reason, 'Write why the claim is opened again');
    const nextAction = needed(input.nextAction, 'Write the next action');
    const claim = await gprClaim(claimId);
    const state = await this.state(claimId, actor);
    if (!state.allowed.reopen)
      throw conflict(
        state.label === 'Withdrawn by customer'
          ? 'The client ended this claim, so it cannot be opened again here.'
          : 'Only a closed claim can be opened again. Reload the page.',
        'not_closed'
      );
    const [closing] = await db
      .select({ previousStatus: decisions.previousStatus })
      .from(decisions)
      .where(eq(decisions.claimId, claimId))
      .orderBy(desc(decisions.createdAt))
      .limit(1);
    const posted = filingStateOf(claim) === 'posted';
    let held: Awaited<ReturnType<typeof holdBackFromFirm>> = 'none';
    const { closures } = await OpsSettingsService.forStaffTasks(db);
    await ClaimsApplicationService.updateClaimStatus(
      claimId,
      closing?.previousStatus ?? 'processing',
      actor.id,
      reason,
      {
        from: ['rejected'],
        metadata: { reopened: true, nextAction },
        before: async (tx: any) => {
          await lockUnchanged(tx, claim);
          // A firm that has the pack goes on seeing "Versand gesperrt".
          if (!posted)
            held = await holdBackFromFirm(tx, claimId, {
              reason: 'claim opened again; checked first',
              actorId: actor.id,
            });
          if (!posted)
            await tx
              .update(claimsTable)
              .set({
                directPackReleasedAt: null,
                directPackReleasedBy: null,
                ...(claim.handlingRoute === 'law_firm' && claim.reviewStatus
                  ? {
                      reviewStatus: 'pending',
                      reviewStatusAt: new Date(),
                      reviewApprovedBy: null,
                    }
                  : {}),
              })
              .where(eq(claimsTable.id, claimId));
          const id = await this.record(tx, actor, {
            claimId,
            kind: 'reopened',
            reason,
            nextAction,
          });
          await insertTask(tx, {
            claimId,
            type: 'general',
            title: nextAction,
            detail: `Claim opened again: ${reason}`,
            ownerId: await eligibleOwner(tx, 'general', actor.id),
            dueDate: taskDueDate(
              'general',
              addDaysIso(todayBerlin(), 1),
              closures
            ),
            dedupeKey: `claim_reopened:${id}`,
            createdBy: actor.id,
            rule: 'claim_reopened',
          });
          await syncSignatureTask(tx, claimId, actor.id);
        },
      }
    );
    await tellOps(claim, held);
    await ClosedCasesService.endIfActive(claimId, { id: actor.id });
    return this.state(claimId, actor);
  }

  private static async record(
    tx: any,
    actor: TaskViewer,
    row: Omit<typeof decisions.$inferInsert, 'decidedBy'>
  ): Promise<string> {
    const [saved] = await tx
      .insert(decisions)
      .values({ ...row, decidedBy: actor.id })
      .returning({ id: decisions.id });
    await tx.insert(auditLogs).values({
      userId: actor.id,
      action: `eligibility_${row.kind}`,
      resource: 'claim',
      resourceId: row.claimId,
      details: { decisionId: saved.id, filingState: row.filingState ?? null },
    });
    return saved.id;
  }

  /** The decision answers what was asked about it. */
  private static async settleReviews(
    tx: any,
    claimId: string,
    outcome: string,
    reason: string,
    actor: TaskViewer
  ): Promise<void> {
    const open: { id: string }[] = await tx
      .select({ id: internalReviews.id })
      .from(internalReviews)
      .innerJoin(decisions, eq(decisions.reviewId, internalReviews.id))
      .where(
        and(eq(decisions.claimId, claimId), eq(internalReviews.state, 'open'))
      );
    for (const { id } of open)
      await InternalReviewsService.settle(
        tx,
        id,
        `${outcome} ${reason}`,
        actor
      );
  }
}
