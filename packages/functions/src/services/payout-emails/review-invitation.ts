/**
 * The GPR review invitation E5 (launch handover ch. 09): at most one e-mail
 * per claim, with at most one Trustpilot copy. Off until a manager sets a
 * start date (Settings, "review_invitation"). CompanyPension keeps the
 * review part of its arrival check.
 *
 * `run` is called with the payout e-mails (after every payout event and once
 * a day). It claims the invitation in the database before it sends, so that
 * two runs at the same moment cannot both send, and reads the case again
 * right before. A failed attempt is repeated by the next run with the
 * destination of the first. A run that stopped in between is not repeated:
 * nobody knows whether that mail left.
 */

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  reviewInvitations,
  reviewOptOuts,
  type ReviewInvitation,
} from '../../drizzle/schema/after-payout';
import { claimsTable } from '../../drizzle/schema/claims';
import { claimCase } from '../client-updates/case-columns';
import {
  payoutCustomerInputs,
  payoutReleases,
} from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { hasEffectiveWithdrawal } from '../contract-withdrawal';
import {
  renderPayoutEmailHtml,
  renderPayoutEmailText,
} from '../gpr-payout/email-templates/layout';
import { clientReplyTo, mailBrandForClaim } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { finalDispatchOn } from '../payout-flow/completion';
import { todayBerlin } from '../payout-flow/deadlines';
import { isContactPaused, readinessGated } from '../payout-flow/readiness';
import { clientTransfer } from '../payout-queue/lines';
import { sendRawPayoutEmail } from './send';
import { senderIdentity } from './signers';
import { PRODUCT_FIELDS } from './templates';
import {
  reviewInvitationDue,
  type ReviewCase,
  type ReviewDecision,
} from './review-invitation-rules';
import {
  REVIEW_INVITATION_VERSION,
  reviewInvitationEmail,
} from './review-invitation-text';

type ClaimRow = typeof claimsTable.$inferSelect;

export const reviewInvitationKey = (claimId: string) => `REVIEWINV:${claimId}`;
export const REVIEW_TEMPLATE = 'E5R';

/** Open alerts that mean the payment itself is in question. */
const PAYMENT_PROBLEMS = [
  'payment_not_received',
  'transfer_corrected',
  'transfer_reported',
  'payment_returned',
  'bank_change_hold',
] as const;

const berlin = (d: Date | null) => (d ? todayBerlin(d) : null);

interface Loaded {
  claim: ClaimRow;
  email: string | null;
  managerEmail: string | null;
  record: ReviewInvitation | null;
  /** When the invitation went out; also one of the older e-mail. */
  sentAt: Date | null;
  /** An older e-mail (before this service) carried it. */
  older: boolean;
  optOut: { note: string; at: Date } | null;
  decision: ReviewDecision;
}

export class ReviewInvitationService {
  /** Null: not a GPR escrow case. */
  private static async load(
    claimId: string,
    now: Date,
    /** The attempt of this run, which is no earlier invitation. */
    ownAttempt?: string
  ): Promise<Loaded | null> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || !readinessGated(claim)) return null;
    const [user] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, claim.userId))
      .limit(1);
    const [cc] = await db
      .select({ managerEmail: claimCase.communicationOwnerEmail })
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .limit(1);
    const [record] = await db
      .select()
      .from(reviewInvitations)
      .where(eq(reviewInvitations.claimId, claimId))
      .limit(1);
    const [marker] = await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.eventKey, reviewInvitationKey(claimId)))
      .limit(1);
    const [optOut] = await db
      .select({ note: reviewOptOuts.note, at: reviewOptOuts.createdAt })
      .from(reviewOptOuts)
      .where(eq(reviewOptOuts.userId, claim.userId))
      .limit(1);
    const releases = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claimId),
          eq(payoutReleases.status, 'signed')
        )
      );
    const lines = releases.length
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
    const problems = await db
      .select({ id: payoutTasks.id })
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          eq(payoutTasks.status, 'open'),
          inArray(payoutTasks.kind, [...PAYMENT_PROBLEMS])
        )
      )
      .limit(1);
    const disputes = await db
      .select({ id: payoutCustomerInputs.id })
      .from(payoutCustomerInputs)
      .where(
        and(
          eq(payoutCustomerInputs.claimId, claimId),
          eq(payoutCustomerInputs.status, 'open')
        )
      )
      .limit(1);
    const older = !!marker && !record;
    const today = todayBerlin(now);
    const input: ReviewCase = {
      today,
      startsOn: (await OpsSettingsService.reviewInvitation()).startsOn,
      // A failed attempt is no invitation.
      invited:
        older ||
        (!!record && record.status !== 'failed' && record.id !== ownAttempt),
      optedOut: !!optOut,
      contactPaused: isContactPaused(claim, today),
      ended:
        claim.status === 'rejected' || (await hasEffectiveWithdrawal(claimId)),
      payoutHold: !!claim.payoutHoldAt,
      disputeOpen: disputes.length > 0,
      paymentProblem: problems.length > 0,
      releases: releases.map((r) => ({
        id: r.id,
        dispatchedOn: finalDispatchOn(
          r,
          clientTransfer(lines.filter((l) => l.payoutReleaseId === r.id))
            ?.completedOn ?? null
        ),
        receiptStatus: r.receiptStatus as 'confirmed' | 'not_received' | null,
        receiptStatusOn: berlin(r.receiptStatusAt),
        expectedArrival: r.expectedArrivalDate,
        completedOn: berlin(r.completedAt),
        held: !!r.heldAt,
      })),
    };
    return {
      claim,
      email: user?.email ?? null,
      managerEmail: cc?.managerEmail ?? null,
      record: record ?? null,
      sentAt: record ? record.sentAt : (marker?.sentAt ?? null),
      older,
      optOut: optOut ?? null,
      decision: reviewInvitationDue(input),
    };
  }

  /** Sends the invitation of this claim if it is due. Never throws. */
  static async run(claimId: string, now: Date = new Date()): Promise<boolean> {
    try {
      // Switched off costs one cached look.
      if (!(await OpsSettingsService.reviewInvitation()).startsOn) return false;
      const first = await this.load(claimId, now);
      if (!first?.decision.due || !first.email) return false;
      const record = await this.take(first, first.decision);
      if (!record) return false;
      // Again, right before it goes out: an answer, a hold or an opt-out may
      // have come in since.
      const c = await this.load(claimId, now, record.id).catch(() => null);
      if (!c?.decision.due || !c.email) {
        await this.giveBack(record, false);
        return false;
      }
      if (!(await this.send(c, record, c.decision.opening))) {
        await this.giveBack(record, true);
        return false;
      }
      // From here on it is out: whatever fails now, it is not sent again.
      await db.transaction(async (tx: any) => {
        await tx
          .update(reviewInvitations)
          .set({ status: 'sent', sentAt: now, updatedAt: now })
          .where(eq(reviewInvitations.id, record.id));
        await tx
          .update(payoutEmailLog)
          .set({ status: 'sent', sentAt: now })
          .where(eq(payoutEmailLog.eventKey, reviewInvitationKey(claimId)));
        await tx.insert(auditLogs).values({
          userId: null,
          action: 'review_invitation_sent',
          resource: 'claim',
          resourceId: claimId,
          details: {
            releaseId: record.releaseId,
            destination: record.destination,
            trustpilotCopy: !!record.bcc,
            attempts: record.attempts,
          },
        });
      });
      return true;
    } catch (error) {
      logger.error('Review invitation failed', {
        claimId,
        ...toErrorMeta(error),
      });
      return false;
    }
  }

  /** Claims the invitation for this run; null: another run has it. */
  private static async take(
    c: Loaded,
    due: Extract<ReviewDecision, { due: true }>
  ): Promise<ReviewInvitation | null> {
    const claimId = c.claim.id;
    const setting = await OpsSettingsService.reviewInvitation();
    const url =
      setting.destination === 'google'
        ? setting.googleUrl
        : setting.provenExpertUrl;
    const bcc = (await OpsSettingsService.payoutReviews()).gpr.trustpilotBcc;
    if (!c.record && !url) return null;
    return db.transaction(async (tx: any) => {
      const [row] = c.record
        ? // A retry keeps the destination and the copy of the first attempt.
          await tx
            .update(reviewInvitations)
            .set({
              status: 'sending',
              attempts: c.record.attempts + 1,
              opening: due.opening,
              releaseId: due.releaseId,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(reviewInvitations.id, c.record.id),
                eq(reviewInvitations.status, 'failed')
              )
            )
            .returning()
        : await tx
            .insert(reviewInvitations)
            .values({
              claimId,
              releaseId: due.releaseId,
              destination: setting.destination,
              url: url!,
              bcc,
              opening: due.opening,
              status: 'sending',
            })
            .onConflictDoNothing({ target: reviewInvitations.claimId })
            .returning();
      if (!row) return null;
      const [logged] = await tx
        .insert(payoutEmailLog)
        .values({
          claimId,
          releaseId: due.releaseId,
          template: REVIEW_TEMPLATE,
          eventKey: reviewInvitationKey(claimId),
          templateVersion: REVIEW_INVITATION_VERSION,
          recipient: c.email!,
          bcc: row.bcc,
        })
        .onConflictDoNothing({ target: payoutEmailLog.eventKey })
        .returning({ id: payoutEmailLog.id });
      // The older e-mail carried it in this very moment.
      if (!logged) throw new Error('The review was already invited');
      return row as ReviewInvitation;
    });
  }

  /** Not sent: free for the next run. */
  private static async giveBack(
    record: ReviewInvitation,
    tried: boolean
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      await tx
        .delete(payoutEmailLog)
        .where(
          eq(payoutEmailLog.eventKey, reviewInvitationKey(record.claimId))
        );
      if (!tried && record.attempts === 1)
        await tx
          .delete(reviewInvitations)
          .where(eq(reviewInvitations.id, record.id));
      else
        await tx
          .update(reviewInvitations)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(eq(reviewInvitations.id, record.id));
    });
  }

  private static async send(
    c: Loaded,
    record: ReviewInvitation,
    opening: ReviewInvitation['opening']
  ): Promise<boolean> {
    const sender = senderIdentity(
      'gpr',
      null,
      await OpsSettingsService.payoutSigner()
    );
    const mail = reviewInvitationEmail({
      firstName: c.claim.firstName || 'there',
      opening,
      destination: record.destination,
      url: record.url,
      trustpilot: !!record.bcc,
    });
    const content = {
      ...mail,
      closing: '',
      signature: '',
      // Only one place to leave a review: no Trustpilot link either.
      signer: { ...sender.signer, trustpilot: null },
      brand: PRODUCT_FIELDS.gpr.brand,
    };
    return sendRawPayoutEmail({
      fromName: sender.fromName,
      to: c.email!,
      bcc: record.bcc,
      replyTo: clientReplyTo(c.managerEmail, mailBrandForClaim(c.claim)),
      subject: mail.subject,
      html: renderPayoutEmailHtml(content),
      text: renderPayoutEmailText(content),
    });
  }

  // ---------------- for staff and other services ----------------

  /**
   * When the invitation of this claim really went out; null for none, a
   * failed or an uncertain attempt. For the referral e-mail (ch. 10).
   */
  static async sentAt(claimId: string): Promise<Date | null> {
    const [record] = await db
      .select()
      .from(reviewInvitations)
      .where(eq(reviewInvitations.claimId, claimId))
      .limit(1);
    if (record) return record.status === 'sent' ? record.sentAt : null;
    const [older] = await db
      .select({ at: payoutEmailLog.sentAt })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.eventKey, reviewInvitationKey(claimId)))
      .limit(1);
    return older?.at ?? null;
  }

  static async view(claimId: string, now: Date = new Date()) {
    const c = await this.load(claimId, now);
    if (!c) return null;
    const block = c.decision.due ? null : c.decision.block;
    return {
      state: c.older
        ? ('sent' as const)
        : c.record
          ? c.record.status
          : c.decision.due
            ? ('due' as const)
            : ('none' as const),
      sentAt: c.sentAt?.toISOString() ?? null,
      destination: c.record?.destination ?? null,
      /** Why nothing goes out now; null when it is due or was sent. */
      block: block === 'invited' ? null : block,
      dueOn: c.decision.due ? null : c.decision.dueOn,
      optOut: c.optOut
        ? { note: c.optOut.note, at: c.optOut.at.toISOString() }
        : null,
    };
  }

  /** The client asked for no review requests, or takes that back. */
  static async setOptOut(
    claimId: string,
    input: { optedOut: boolean; note: string },
    actor: { id: string }
  ): Promise<void> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || !readinessGated(claim)) {
      const { PayoutFlowError } = await import('../payout-flow');
      throw new PayoutFlowError('Claim not found', 404);
    }
    await db.transaction(async (tx: any) => {
      const rows = input.optedOut
        ? await tx
            .insert(reviewOptOuts)
            .values({
              userId: claim.userId,
              note: input.note,
              createdBy: actor.id,
            })
            .onConflictDoNothing({ target: reviewOptOuts.userId })
            .returning({ userId: reviewOptOuts.userId })
        : await tx
            .delete(reviewOptOuts)
            .where(eq(reviewOptOuts.userId, claim.userId))
            .returning({ userId: reviewOptOuts.userId });
      if (rows.length)
        await tx.insert(auditLogs).values({
          userId: actor.id,
          action: input.optedOut ? 'review_opt_out' : 'review_opt_out_removed',
          resource: 'claim',
          resourceId: claimId,
          details: { note: input.note },
        });
    });
  }
}
