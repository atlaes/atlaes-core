/**
 * Hold and resume of a case ATLAES has to correct after its release to the
 * law firm (launch handover v1.2 ch. 03 "Correcting client details after
 * online submission"). GPR only.
 *
 *   open    the pack is taken back, the firm's portal shows "Versand
 *           gesperrt", and the ATLAES check starts again
 *   answer  what the firm said about copies it had: not posted and set
 *           aside, or posted (which version)
 *   resume  the firm gets a new pack: same release date, same Aktenzeichen
 *   settle  the application was posted: a manager records what was done
 *
 * The approval, the daily run and a cleared hold on filing never end it;
 * only `resume` does, or a change of the route: after the firm confirmed that
 * it did not post, or when it never downloaded a pack. A case stopped for another reason after the download has
 * the same hold (cause `stopped`, opened by firm-stop.ts), but the firm can
 * record a posting itself. It clears nothing but itself. A posted application
 * keeps its pack, its date and the DRV clock. Payouts and money are not
 * touched. Nobody writes to the law firm: staff get a task.
 */

import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import {
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../drizzle/schema/claims';
import {
  correctionHolds as holds,
  type CorrectionHoldRow,
  type FirmAnswer,
  type HoldCause,
  type HoldEnd,
  type HoldFilingState,
} from '../drizzle/schema/correction-holds';
import { identityCorrections } from '../drizzle/schema/identity-corrections';
import { auditLogs } from '../drizzle/schema/shared';
import { can, forbiddenMessage, type Capability } from '../utils/staff-roles';
import type { TaskViewer } from '../utils/staff-tasks';
import { filesChanged } from './claim-checks';
import type { ReleaseBlock } from './claim-review-rules';
import { firmHasCopies, openCorrectionHold } from './correction-hold-state';
import {
  addPostedTask,
  askKey,
  endStop,
  holdBackFromFirm,
  isStopped,
  postedKeys,
} from './firm-stop';
import { syncSignatureTask } from './identity-signature-task';
import { reviewAfterCorrections } from './client-requests/store';
import { isPosted, postedByDate } from './document-signing/pack-current';
import { gprGateOf } from './firm-release';
import { LawFirmService } from './law-firm';
import { keepOriginalsWithRelease } from './paper-originals';
import { PackVersionsService } from './pack-versions';
import { StaffTaskError, people, type TaskPerson } from './staff-tasks';
import { StaffTaskSources } from './staff-tasks/sources';
import { closeReleaseTask } from './staff-tasks/release-ready';
import { closeForSource } from './staff-tasks/store';

type ClaimRow = typeof claimsTable.$inferSelect;

export interface CorrectionHoldView {
  id: string;
  cause: HoldCause;
  reason: string;
  filingState: HoldFilingState;
  /** Pack version the firm had; null: none, so no copy can be posted. */
  downloadedVersion: number | null;
  openedBy: TaskPerson | null;
  openedAt: string;
  firmAnswer: FirmAnswer | null;
  copiesSetAside: boolean;
  postedVersion: number | null;
  firmAnswerNote: string | null;
  firmAnsweredBy: TaskPerson | null;
  firmAnsweredAt: string | null;
  /** Who recorded "posted" last, also after it was taken back. */
  postedRecorded: { by: TaskPerson | null; at: string } | null;
  endKind: HoldEnd | null;
  endNote: string | null;
  endedBy: TaskPerson | null;
  endedAt: string | null;
}

export interface CorrectionHoldState {
  claimId: string;
  open: CorrectionHoldView | null;
  history: CorrectionHoldView[];
  posted: boolean;
  /** Why the case cannot go back to the firm yet; null: it can. */
  resumeBlock: string | null;
  allowed: {
    open: boolean;
    answer: boolean;
    /** Taking back "posted" while no date is recorded. */
    changeAnswer: boolean;
    resume: boolean;
    settle: boolean;
  };
}

const OPEN_STATUSES = ['submitted', 'processing'];
const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const needed = (value: string | null | undefined, message: string) => {
  const v = value?.trim();
  if (!v) throw invalid(message);
  return v;
};

function mustBeAble(actor: TaskViewer, capability: Capability): void {
  if (!can(actor.role, capability))
    throw new StaffTaskError(
      forbiddenMessage(capability),
      403,
      'role_forbidden'
    );
}

/** With the firm and open, or already posted by it. */
function holdable(claim: ClaimRow): boolean {
  return (
    OPEN_STATUSES.includes(claim.status ?? '') &&
    claim.handlingRoute === 'law_firm' &&
    !!(claim.lawFirmReleasedAt || claim.lawFirmSubmittedAt)
  );
}

async function gprClaim(
  claimId: string,
  exec: any = db,
  lock = false
): Promise<ClaimRow> {
  const query = exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [claim] = await (lock ? query.for('update') : query);
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw invalid('Correction holds are for GPR claims only', 'not_gpr');
  return claim;
}

/** The hold the person looked at, still open, with the claim locked. */
async function lockHold(
  tx: any,
  claimId: string,
  holdId: string
): Promise<{ claim: ClaimRow; hold: CorrectionHoldRow }> {
  const claim = await gprClaim(claimId, tx, true);
  const hold = await openCorrectionHold(claimId, tx);
  if (!hold || hold.id !== holdId)
    throw conflict(
      'This hold was changed in the meantime. Reload the page.',
      'changed'
    );
  return { claim, hold };
}

/** Timeline and audit log. No personal data: the reason is in the table. */
async function record(
  tx: any,
  claim: ClaimRow,
  actorId: string | null,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId: claim.id,
    state,
    previousState: state,
    triggeredBy: 'admin',
    metadata: { action, adminUserId: actorId, ...details },
  });
  await tx.insert(auditLogs).values({
    userId: actorId,
    action,
    resource: 'claim',
    resourceId: claim.id,
    details,
  });
}

/**
 * Held before the firm had a pack, but a posting date is on the claim: that
 * blocks `resume`, so "not posted" can be recorded here, too.
 */
const dateWithoutPack = async (
  claim: ClaimRow,
  hold: CorrectionHoldRow,
  exec: any = db
): Promise<boolean> =>
  hold.filingState === 'released' &&
  (await postedByDate([claim.id], exec)).has(claim.id);

/** What the firm still has to answer before `resume`. */
function answerBlock(hold: CorrectionHoldRow): string | null {
  if (hold.firmAnswer === 'posted')
    return 'The law firm posted the application; it records the posting date in its portal.';
  if (hold.filingState !== 'downloaded') return null;
  if (!hold.firmAnswer)
    return 'Record first whether the law firm posted the pack it downloaded.';
  return hold.copiesSetAside
    ? null
    : 'The law firm has to set its copies of the old pack aside first.';
}

/** Taken out of the portal during the hold (firm-stop.ts): see `endWithRelease`. */
const TAKEN_BACK =
  'The case was taken back from the law firm. Release it again in the ATLAES check; that ends the hold.';

/** The same checks as before the first release (firm-release.ts). */
async function gateBlock(
  claim: ClaimRow,
  tx?: any
): Promise<{
  block: ReleaseBlock;
  message: string;
  reopened?: string;
} | null> {
  const { block, message, reopened } = await gprGateOf(claim, new Date(), {
    tx,
    duringCorrection: true,
  });
  return block
    ? {
        block,
        reopened,
        message: (message ?? 'The case is not ready').replace(
          /^Invalid release: (.)/,
          (_, c: string) => c.toUpperCase()
        ),
      }
    : null;
}

/** The last "posted" staff recorded per hold; the row keeps one answer. */
async function postedAnswers(
  claimId: string
): Promise<Map<string, { by: string | null; at: Date }>> {
  const rows = await db
    .select({
      by: auditLogs.userId,
      at: auditLogs.createdAt,
      holdId: sql<string>`${auditLogs.details}->>'holdId'`,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, 'correction_hold_firm_answer'),
        sql`${auditLogs.details}->>'answer' = 'posted'`
      )
    )
    .orderBy(auditLogs.createdAt);
  return new Map(rows.map((r) => [r.holdId, { by: r.by, at: r.at! }]));
}

/** An approval was given for data that changed since. */
export async function checkAgain(
  tx: any,
  claimId: string,
  actorId: string
): Promise<void> {
  const again = await tx
    .update(claimsTable)
    .set({
      reviewStatus: 'pending',
      reviewStatusAt: new Date(),
      reviewApprovedBy: null,
    })
    .where(
      and(eq(claimsTable.id, claimId), eq(claimsTable.reviewStatus, 'approved'))
    )
    .returning({ id: claimsTable.id });
  if (again.length) await StaffTaskSources.reviewStarted(tx, claimId, actorId);
}

export class CorrectionHoldsService {
  static async state(
    claimId: string,
    viewer: TaskViewer
  ): Promise<CorrectionHoldState> {
    const claim = await gprClaim(claimId);
    const rows = await whenTableExists<CorrectionHoldRow[]>(
      () =>
        db
          .select()
          .from(holds)
          .where(eq(holds.claimId, claimId))
          .orderBy(desc(holds.openedAt)),
      []
    );
    const postings = rows.length
      ? await postedAnswers(claimId)
      : new Map<string, { by: string | null; at: Date }>();
    const who = await people([
      ...rows.flatMap((r) => [r.openedBy, r.firmAnsweredBy, r.endedBy]),
      ...[...postings.values()].map((p) => p.by),
    ]);
    const person = (id: string | null) => (id ? (who.get(id) ?? null) : null);
    const views = rows.map((r) => ({
      id: r.id,
      cause: r.cause,
      reason: r.reason,
      filingState: r.filingState,
      downloadedVersion: r.downloadedVersion,
      openedBy: person(r.openedBy),
      openedAt: r.openedAt.toISOString(),
      firmAnswer: r.firmAnswer,
      copiesSetAside: r.copiesSetAside,
      postedVersion: r.postedVersion,
      firmAnswerNote: r.firmAnswerNote,
      firmAnsweredBy: person(r.firmAnsweredBy),
      firmAnsweredAt: r.firmAnsweredAt?.toISOString() ?? null,
      postedRecorded: postings.has(r.id)
        ? {
            by: person(postings.get(r.id)!.by),
            at: postings.get(r.id)!.at.toISOString(),
          }
        : null,
      endKind: r.endKind,
      endNote: r.endNote,
      endedBy: person(r.endedBy),
      endedAt: r.endedAt?.toISOString() ?? null,
    }));
    const current = rows.find((r) => !r.endedAt) ?? null;
    const posted = !!claim.lawFirmSubmittedAt;
    const manage = can(viewer.role, 'correction_holds.manage');
    const settle = can(viewer.role, 'correction_holds.settle');
    const waits = current && !posted ? answerBlock(current) : null;
    const gate = current && !posted && !waits ? await gateBlock(claim) : null;
    const takenBack = !!current && !posted && !claim.lawFirmReleasedAt;
    const resumeBlock =
      waits ?? gate?.message ?? (takenBack ? TAKEN_BACK : null);
    return {
      claimId,
      open: views.find((v) => !v.endedAt) ?? null,
      history: views.filter((v) => v.endedAt),
      posted,
      resumeBlock,
      allowed: {
        open: !current && manage && holdable(claim),
        answer:
          !!current &&
          manage &&
          !posted &&
          current.firmAnswer !== 'posted' &&
          (current.filingState === 'downloaded' ||
            (await dateWithoutPack(claim, current))),
        changeAnswer:
          !!current && settle && !posted && current.firmAnswer === 'posted',
        // After a changed file it sends the case back to the check.
        resume:
          !!current &&
          manage &&
          !posted &&
          !takenBack &&
          (!resumeBlock || gate?.block === 'files_changed'),
        settle: !!current && settle && posted,
      },
    };
  }

  /** Sets the hold. Also records it for an application already posted. */
  static async open(
    claimId: string,
    input: { reason: string },
    actor: TaskViewer
  ): Promise<CorrectionHoldState> {
    mustBeAble(actor, 'correction_holds.manage');
    const reason = needed(input.reason, 'Write why the case is held');
    const { claim, stopped } = await db.transaction(async (tx: any) => {
      const claim = await gprClaim(claimId, tx, true);
      if (await openCorrectionHold(claimId, tx))
        throw conflict('This case is already on hold.', 'already_held');
      if (!holdable(claim))
        throw conflict(
          'Only an open case that was released to the law firm can be held. Before the release, correct it in the ATLAES check.',
          'not_released'
        );
      return { claim, ...(await this.openIn(tx, claim, reason, actor.id)) };
    });
    // An internal e-mail; the firm is not told.
    if (stopped) await LawFirmService.notifyOpsOfCaseUpdate(claim, 'stopped');
    return this.state(claimId, actor);
  }

  /** The same in the caller's transaction; the claim is locked and holdable. */
  static async openIn(
    tx: any,
    claim: ClaimRow,
    reason: string,
    actorId: string | null
  ): Promise<{ hold: CorrectionHoldRow; stopped: boolean }> {
    const claimId = claim.id;
    const posted = !!claim.lawFirmSubmittedAt;
    // First, so that a pack from before the version history gets its row.
    if (!posted)
      await holdBackFromFirm(tx, claimId, {
        reason,
        actorId,
        keepInPortal: true,
      });
    const version = await PackVersionsService.lastDownloaded(tx, claimId);
    const [hold]: CorrectionHoldRow[] = await tx
      .insert(holds)
      .values({
        claimId,
        reason,
        filingState: posted
          ? 'posted'
          : version || claim.lawFirmDownloadedAt
            ? 'downloaded'
            : 'released',
        downloadedVersion: version?.version ?? null,
        ...(posted ? { postedVersion: version?.version ?? null } : {}),
        openedBy: actorId,
      })
      .returning();
    await record(tx, claim, actorId, 'correction_hold_opened', {
      holdId: hold.id,
      filingState: hold.filingState,
      downloadedVersion: hold.downloadedVersion,
    });
    if (posted) {
      await addPostedTask(tx, hold, actorId, hold.postedVersion);
      return { hold, stopped: false };
    }
    if (claim.reviewStatus !== 'changes_requested') {
      const now = new Date();
      await tx
        .update(claimsTable)
        .set({
          reviewStatus: 'pending',
          reviewStatusAt: now,
          reviewApprovedBy: null,
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await StaffTaskSources.reviewStarted(tx, claimId, actorId);
    }
    return { hold, stopped: true };
  }

  /**
   * Staff ask the client for a correction of a released case, downloaded or
   * not: held in the firm's portal with its release date, instead of
   * vanishing from it. False when there is nothing to hold: another service,
   * not released, or held already.
   */
  static async holdForClientCorrection(
    claimId: string,
    actorId: string
  ): Promise<boolean> {
    const held = await db.transaction(async (tx: any) => {
      const [claim]: ClaimRow[] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (
        !claim ||
        resolveCaseType(claim) !== 'drv_refund' ||
        !holdable(claim) ||
        claim.lawFirmSubmittedAt ||
        (await openCorrectionHold(claimId, tx))
      )
        return null;
      await this.openIn(
        tx,
        claim,
        'Correction requested from the client in the ATLAES check',
        actorId
      );
      return claim;
    });
    if (held) await LawFirmService.notifyOpsOfCaseUpdate(held, 'stopped');
    return !!held;
  }

  /**
   * What is in a pack the firm has changes: held first, in the caller's
   * transaction, so that the old copy is not posted. Null when there is
   * nothing to hold: another service, no copy at the firm, held already, or
   * posted. Who calls it: routes/firm-pack-replaced.db.test.ts.
   */
  static async holdForNewPack(
    tx: any,
    claimId: string,
    reason: string,
    actorId: string | null
  ): Promise<ClaimRow | null> {
    const [claim]: ClaimRow[] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    if (
      !claim ||
      resolveCaseType(claim) !== 'drv_refund' ||
      !holdable(claim) ||
      (await isPosted(claim, tx)) ||
      (await openCorrectionHold(claimId, tx)) ||
      !(await firmHasCopies(claimId, tx))
    )
      return null;
    await this.openIn(tx, claim, reason, actorId);
    return claim;
  }

  /**
   * Staff move a case to direct filing while the firm has a pack: stopped
   * in its portal first. False when it has none, or its answer is known.
   */
  static async stopForRouteChange(
    claimId: string,
    actorId: string
  ): Promise<boolean> {
    const stopped = await db.transaction(async (tx: any) => {
      const claim = await gprClaim(claimId, tx, true);
      if (
        !holdable(claim) ||
        claim.lawFirmSubmittedAt ||
        (await openCorrectionHold(claimId, tx)) ||
        !(await firmHasCopies(claimId, tx))
      )
        return null;
      await holdBackFromFirm(tx, claimId, {
        reason: 'change to direct filing',
        actorId,
      });
      return claim;
    });
    if (stopped) await LawFirmService.notifyOpsOfCaseUpdate(stopped, 'stopped');
    return !!stopped;
  }

  /** What the firm told ATLAES about the copies it had. */
  static async answer(
    claimId: string,
    input: {
      holdId: string;
      answer: FirmAnswer;
      copiesSetAside?: boolean;
      postedVersion?: number | null;
      note: string;
    },
    actor: TaskViewer
  ): Promise<CorrectionHoldState> {
    mustBeAble(actor, 'correction_holds.manage');
    const note = needed(
      input.note,
      'Write who at the law firm answered, when and how'
    );
    await db.transaction(async (tx: any) => {
      const { claim, hold } = await lockHold(tx, claimId, input.holdId);
      if (claim.lawFirmSubmittedAt)
        throw conflict(
          'The law firm recorded the posting in the meantime. Reload the page.',
          'filing_state_changed'
        );
      const hadPack = hold.filingState === 'downloaded';
      if (
        !hadPack &&
        !(
          input.answer === 'not_posted' &&
          (await dateWithoutPack(claim, hold, tx))
        )
      )
        throw conflict('The law firm never had a pack of this case.');
      const copiesSetAside =
        hadPack && input.answer === 'not_posted' && !!input.copiesSetAside;
      if (hold.firmAnswer === 'posted')
        mustBeAble(actor, 'correction_holds.settle');
      const posted = input.answer === 'posted';
      const counted = await isPosted(claim, tx);
      const version = posted
        ? (input.postedVersion ?? hold.downloadedVersion)
        : null;
      if (
        version &&
        !(await PackVersionsService.lastDownloaded(tx, claimId, version))
      )
        throw invalid(`The law firm never downloaded version ${version}.`);
      await tx
        .update(holds)
        .set({
          firmAnswer: input.answer,
          copiesSetAside,
          postedVersion: version,
          firmAnswerNote: note,
          firmAnsweredBy: actor.id,
          firmAnsweredAt: new Date(),
        })
        .where(eq(holds.id, hold.id));
      await record(tx, claim, actor.id, 'correction_hold_firm_answer', {
        holdId: hold.id,
        previousAnswer: hold.firmAnswer,
        answer: input.answer,
        copiesSetAside,
        postedVersion: version,
        note,
      });
      // Corrected while the pack counted as posted: that left the approval
      // alone, but now a new pack is due.
      if (hold.firmAnswer === 'posted' && !posted) {
        const [corrected] = await tx
          .select({ id: identityCorrections.id })
          .from(identityCorrections)
          .where(
            and(
              eq(identityCorrections.holdId, hold.id),
              eq(identityCorrections.stage, 'posted')
            )
          )
          .limit(1);
        if (corrected) {
          await tx
            .update(holds)
            .set({ cause: 'correction' })
            .where(eq(holds.id, hold.id));
          await checkAgain(tx, claimId, actor.id);
        }
      }
      // Requests that ended while it counted as posted left the check alone.
      if (counted && !(await isPosted(claim, tx)))
        await reviewAfterCorrections(tx, claimId, actor.id);
      const by = { actorId: actor.id, reason: 'The law firm answered' };
      if ((posted || copiesSetAside) && claim.lawFirmStoppedAt)
        await closeForSource(
          tx,
          { dedupeKeys: [askKey(claimId, claim.lawFirmStoppedAt)] },
          by
        );
      if (posted) await addPostedTask(tx, hold, actor.id, version);
      else
        await closeForSource(
          tx,
          { dedupeKeys: postedKeys(hold) },
          { actorId: actor.id, reason: 'Not posted after all' },
          'cancelled'
        );
      await syncSignatureTask(tx, claimId, actor.id);
    });
    return this.state(claimId, actor);
  }

  /** "Resume submission": after the new check the firm gets a new pack. */
  static async resume(
    claimId: string,
    input: { holdId: string },
    actor: TaskViewer
  ): Promise<CorrectionHoldState> {
    mustBeAble(actor, 'correction_holds.manage');
    const refused = await db.transaction(async (tx: any) => {
      const { claim, hold } = await lockHold(tx, claimId, input.holdId);
      if (claim.lawFirmSubmittedAt)
        throw conflict(
          'The application was posted, so there is nothing to resume.',
          'filing_state_changed'
        );
      const waits = answerBlock(hold);
      if (waits) throw conflict(waits, 'not_ready');
      if (!claim.lawFirmReleasedAt) throw conflict(TAKEN_BACK, 'not_ready');
      const gate = await gateBlock(claim, tx);
      if (gate) {
        // As at the first release: kept, so it is not thrown in here.
        if (gate.block === 'files_changed')
          await filesChanged(tx, claimId, {
            actorId: actor.id,
            reason: gate.reopened ?? 'A file changed after the approval',
          });
        return gate.message;
      }
      await this.end(tx, hold, 'resumed', null, actor.id);
      // As after a pack that was replaced: the firm starts with a new
      // download. The release date and the Aktenzeichen stay.
      await tx
        .update(claimsTable)
        .set({
          lawFirmDownloadedAt: null,
          lawFirmCaseState: 'new',
          lawFirmOverdueWarnedAt: null,
        })
        .where(eq(claimsTable.id, claimId));
      if (!isStopped(claim) || !(await endStop(tx, claimId, actor.id)))
        throw conflict(
          'The case changed at the same moment. Reload the page.',
          'changed'
        );
      await keepOriginalsWithRelease(tx, claim);
      await record(tx, claim, actor.id, 'correction_hold_resumed', {
        holdId: hold.id,
      });
      await closeReleaseTask(tx, claimId, {
        actorId: actor.id,
        reason: 'Back with the law firm',
      });
      return null;
    });
    if (refused) throw conflict(refused, 'not_ready');
    return this.state(claimId, actor);
  }

  /**
   * A person released a case that was taken back during its hold: the firm
   * may file now, so the hold ends with it. In the release's transaction.
   */
  static async endWithRelease(
    tx: any,
    claim: ClaimRow,
    actorId: string
  ): Promise<void> {
    const hold = await openCorrectionHold(claim.id, tx);
    if (!hold) return;
    await this.end(tx, hold, 'resumed', null, actorId);
    await record(tx, claim, actorId, 'correction_hold_resumed', {
      holdId: hold.id,
      releasedAgain: true,
    });
  }

  /** The application was posted: a manager ends the hold with the outcome. */
  static async settle(
    claimId: string,
    input: { holdId: string; outcome: string },
    actor: TaskViewer
  ): Promise<CorrectionHoldState> {
    mustBeAble(actor, 'correction_holds.settle');
    const outcome = needed(
      input.outcome,
      'Write what was done about the posted application'
    );
    await db.transaction(async (tx: any) => {
      const { claim, hold } = await lockHold(tx, claimId, input.holdId);
      if (!claim.lawFirmSubmittedAt)
        throw conflict(
          'The law firm has not recorded the posting date yet.',
          'not_posted'
        );
      await this.end(tx, hold, 'settled', outcome, actor.id);
      await closeForSource(
        tx,
        { dedupeKeys: postedKeys(hold) },
        { actorId: actor.id, reason: 'A manager recorded the outcome' }
      );
      await record(tx, claim, actor.id, 'correction_hold_settled', {
        holdId: hold.id,
      });
    });
    return this.state(claimId, actor);
  }

  private static async end(
    tx: any,
    hold: CorrectionHoldRow,
    endKind: HoldEnd,
    endNote: string | null,
    endedBy: string
  ): Promise<void> {
    await tx
      .update(holds)
      .set({ endKind, endNote, endedBy, endedAt: new Date() })
      .where(and(eq(holds.id, hold.id), isNull(holds.endedAt)));
  }
}
