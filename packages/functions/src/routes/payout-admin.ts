/**
 * ATLAES Admin side of the payout flow. Mounted at /api/admin/payout;
 * auth + admin like routes/admin.ts.
 *
 *   GET   /claims/:id                     decisions, releases, reports, flags
 *   POST  /claims/:id/decision            multipart { file, receivedAt?, decisionDate?,
 *                                          office?, refundAmountEur?, periods? (JSON),
 *                                          runExtraction? } — attach Bescheid + OCR (E2)
 *   PATCH /claims/:id/decision/:decisionId  corrections (JSON)
 *   POST  /claims/:id/funds               { amountEur, valueDate, reference? } —
 *                                          manual E1 via FundsService (receipt,
 *                                          release, invoice), like the statement upload
 *   PUT   /claims/:id/deregistration-surcharge  { enabled, reason? } — EUR 50
 *                                          surcharge flag (no Abmeldebestätigung);
 *                                          409 once funds are recorded
 *   POST  /releases/:id/invoice           create the invoice in Lexware (number
 *                                          from Lexware, never typed in)
 *   POST  /releases/:id/clear-review      clears "payout details need review"
 *   POST  /releases/:id/match             { note? } — staff match the latest
 *                                          published decision to these funds
 *                                          (spec v1.5); note required when the
 *                                          amounts differ
 *   POST  /releases/:id/cancel            cancels an unsigned release
 *   GET   /customer-inputs                open missing-period reports
 *   POST  /customer-inputs/:id/resolve    { note? }
 *
 * Escrow payout controls (owner spec 30 Oct 2026):
 *   GET   /claims/:id/escrow              hold, contact pause, transfers,
 *                                          e-mail log, payout tasks
 *   POST  /claims/:id/decision/:decisionId/publish  { receivedAt?, atlaesReceivedAt?,
 *                                          reviewBy?, recipient? } — verify a
 *                                          client upload and start the review
 *   PUT   /claims/:id/hold                { reason: string | null }
 *   PUT   /claims/:id/contact-pause       { reason, nextContactDate? } | null
 *   PUT   /claims/:id/decision-direct     { direct: boolean }
 *   POST  /claims/:id/releases/:releaseId/onward  multipart { amount?, currency?,
 *                                          transferDate?, expectedArrival?, receipt? }
 *   PUT   /claims/:id/releases/:releaseId/arrival { date: YYYY-MM-DD | null }
 *   PUT   /claims/:id/releases/:releaseId/delay { reason, updateBy } | null (GPR)
 *   POST  /claims/:id/releases/:releaseId/onward-returned { reason }
 *   POST  /claims/:id/releases/:releaseId/confirmations multipart; private
 *   POST  /claims/:id/releases/:releaseId/confirmations/:confirmationId/publish
 *   POST  /claims/:id/releases/:releaseId/confirmations/:confirmationId/withdraw { reason }
 *   GET   /tasks                          open payout tasks (all cases)
 *   POST  /tasks/:id/resolve              { note? }
 *   GET   /outstanding                    GPR: missing Bescheide and payments
 *   GET   /outstanding/count              of these, to act on today
 *   GET   /outstanding/partial            GPR: part of the money, no task yet
 *   POST  /outstanding/partial/:id/:releaseId/task
 *   POST  /outstanding/:id/follow-up      { key, action?, owner?, nextFollowUpOn? }
 *                                          (:id = claim); never resolves an item
 */

import { Hono, type Context } from 'hono';
import { PayoutOverviewService } from '../services/payout-flow/overview';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { blankTypedText } from '../middleware/typed-text';
import { adminMiddleware } from '../middleware/admin';
import {
  denyWithout,
  requireCapability,
  staffRoleOf,
} from '../middleware/roles';
import { can } from '../utils/staff-roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { PayoutFlowService } from '../services/payout-flow';
import { AWARD_BASES } from '../services/payout-flow/additional-award';
import {
  RefundDocumentsError,
  RefundDocumentsService,
} from '../services/payout-flow/refund-documents';
import {
  followUpPartial,
  partialPayments,
} from '../services/partial-payment-list';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { DecisionReportService } from '../services/payout-flow/decision-report';
import {
  PayoutEmailService,
  PAYOUT_TASK_LABELS,
} from '../services/payout-emails';
import { listStuckEmails } from '../services/payout-emails/stuck';
import { FundsService } from '../services/payout-queue/funds';
import {
  OUTSIDE_CREDIT,
  auditReassignment,
  bookedElsewhere,
  type BookedElsewhere,
} from '../services/payout-queue/booked-elsewhere';
import { InvoicingError, InvoicingService } from '../services/invoicing';
import {
  DECISION_RECIPIENTS,
  type DecisionRecipient,
  type PayoutDecisionPeriod,
} from '../drizzle/schema/payout';
import type { PayoutTaskKind } from '../drizzle/schema/payout-emails';
import { payoutFail, pid } from './payout';
import { readinessGated } from '../services/payout-flow/readiness';
import { withMaskedAccounts } from '../services/payout-flow/release-detail';
import afterPayoutRoutes from './after-payout-admin';
import releaseRoutes from './payout-release-admin';

const router = new Hono();
router.use('*', authMiddleware, adminMiddleware);
router.route('/', releaseRoutes);
router.route('/', afterPayoutRoutes);

const actorOf = (c: Context) => {
  const u = c.get('user') as { id: string; email: string };
  return { id: u.id, email: u.email };
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const periodSchema = z.object({
  from: isoDate,
  to: isoDate,
  entgeltEur: z.number().nonnegative().nullable(),
  contributionsEur: z.number().nonnegative().nullable(),
});

async function json(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

const bad = (c: Context, details: unknown) =>
  c.json({ success: false, error: 'Validation failed', details }, 400);

router.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    const id = pid(c, 'id');
    const state = await PayoutFlowService.getAdminState(id);
    // GPR: full bank data only through "Show bank details", which is logged.
    const gpr = readinessGated(await PayoutFlowService.getClaim(id));
    return c.json({
      success: true,
      ...(gpr ? withMaskedAccounts(state) : state),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout state');
  }
});

router.post('/claims/:id/decision', validateUuidParams('id'), async (c) => {
  try {
    const form = await c.req.formData();
    // A new file, or `documentId`: one that is already on the claim.
    const file = form.get('file');
    const documentId = form.get('documentId');
    const reuse = typeof documentId === 'string' && documentId !== '';
    if (reuse && !z.string().uuid().safeParse(documentId).success)
      return bad(c, { documentId: 'uuid' });
    if (!reuse && (!file || typeof file === 'string'))
      return bad(c, { file: 'Bescheid file required' });
    const str = (k: string) => {
      const v = form.get(k);
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    };
    const receivedAt = str('receivedAt');
    const decisionDate = str('decisionDate');
    const atlaesReceivedAt = str('atlaesReceivedAt');
    const reviewBy = str('reviewBy');
    const notificationDate = str('notificationDate');
    const objectionDeadline = str('objectionDeadline');
    for (const [k, v] of Object.entries({
      receivedAt,
      decisionDate,
      atlaesReceivedAt,
      reviewBy,
      notificationDate,
      objectionDeadline,
    }))
      if (v && !isoDate.safeParse(v).success)
        return bad(c, { [k]: 'YYYY-MM-DD' });
    const recipient = str('recipient');
    if (
      recipient &&
      !(DECISION_RECIPIENTS as readonly string[]).includes(recipient)
    )
      return bad(c, { recipient: DECISION_RECIPIENTS.join(' | ') });
    const amountRaw = str('refundAmountEur');
    const amount = amountRaw ? Number(amountRaw.replace(',', '.')) : null;
    if (amount !== null && !(amount >= 0))
      return bad(c, { refundAmountEur: 'number' });
    const decisionTypeOverride = str('decisionTypeOverride');
    if (
      decisionTypeOverride &&
      (decisionTypeOverride.length < 5 || decisionTypeOverride.length > 1000)
    )
      return bad(c, { decisionTypeOverride: '5 to 1000 characters' });
    let periods: PayoutDecisionPeriod[] | null = null;
    const periodsRaw = str('periods');
    if (periodsRaw) {
      const parsed = z.array(periodSchema).safeParse(JSON.parse(periodsRaw));
      if (!parsed.success) return bad(c, parsed.error.flatten());
      periods = parsed.data;
    }
    const input = {
      receivedAt,
      decisionDate,
      office: str('office'),
      refundAmountEur: amount,
      periods,
      runExtraction: str('runExtraction') !== 'false',
      recipient: recipient as DecisionRecipient | null,
      atlaesReceivedAt,
      reviewBy,
      notificationDate,
      objectionDeadline,
      // GPR: internal until "Verify and publish", whatever is sent here.
      // bAV: verified on entry; publish=false keeps a draft.
      verifyFirst: true,
      publish: str('publish') !== 'false',
      confirmRefundDecision: str('confirmRefundDecision') === 'true',
      decisionTypeOverride,
    };
    const decision = reuse
      ? await PayoutFlowService.recordDecisionFromFile(
          pid(c, 'id'),
          documentId,
          input,
          actorOf(c)
        )
      : await PayoutFlowService.recordDecision(
          pid(c, 'id'),
          { ...input, file: file as File, source: 'admin' },
          actorOf(c)
        );
    const note = await PayoutFlowService.managerMatchNote(pid(c, 'id'));
    return c.json({ success: true, decision, note }, 201);
  } catch (error) {
    return payoutFail(c, error, 'Admin payout decision');
  }
});

const correctionSchema = z.object({
  receivedAt: isoDate.optional(),
  decisionDate: isoDate.nullable().optional(),
  office: z.string().max(255).nullable().optional(),
  refundAmountEur: z.number().nonnegative().nullable().optional(),
  // Further decision: what its amount stands for, and the earlier award.
  awardBasis: z.enum(AWARD_BASES).nullable().optional(),
  priorAwardEur: z.number().positive().nullable().optional(),
  periods: z.array(periodSchema).optional(),
  recipient: z.enum(DECISION_RECIPIENTS).nullable().optional(),
  atlaesReceivedAt: isoDate.optional(),
  reviewBy: isoDate.optional(),
  // Verified by Vividius; both null = no longer verified.
  notificationDate: isoDate.nullable().optional(),
  objectionDeadline: isoDate.nullable().optional(),
});

router.patch(
  '/claims/:id/decision/:decisionId',
  validateUuidParams('id', 'decisionId'),
  async (c) => {
    const parsed = correctionSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const decision = await PayoutFlowService.updateDecision(
        pid(c, 'id'),
        pid(c, 'decisionId'),
        parsed.data,
        actorOf(c)
      );
      const note = await PayoutFlowService.managerMatchNote(pid(c, 'id'));
      return c.json({ success: true, decision, note });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout decision correction');
    }
  }
);

const fundsSchema = z.object({
  amountEur: z.number().positive(),
  valueDate: isoDate,
  reference: z.string().max(500).nullable().optional(),
  confirmAdditionalPayment: z.boolean().optional(),
  // Managers: this credit is known elsewhere and moves to this case.
  confirmReassignment: z.boolean().optional(),
  reassignmentReason: z.string().trim().max(1000).nullish(),
  // Managers: the case has money of the sender, and this is not that money.
  notSenderReason: z.string().trim().min(3).max(1000).nullish(),
});

/** Undoes the booking of a credit that is known from another case. */
class KnownElsewhere extends Error {
  constructor(readonly known: BookedElsewhere) {
    super('Credit known from another case');
  }
}

router.post(
  '/claims/:id/funds',
  validateUuidParams('id'),
  blankTypedText,
  async (c) => {
    const parsed = fundsSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    // Overrides the duplicate-payment warning.
    if (parsed.data.confirmAdditionalPayment) {
      const denied = await denyWithout(c, 'money.approve_difference');
      if (denied) return denied;
    }
    const credit = {
      amountEur: parsed.data.amountEur,
      valueDate: parsed.data.valueDate,
      reference: parsed.data.reference ?? null,
    };
    const { confirmReassignment, reassignmentReason } = parsed.data;
    let known: BookedElsewhere | null = null;
    // Asked for before the booking: nothing else may run inside it.
    const mayNotMove = await denyWithout(c, 'money.reassign');
    try {
      // Through P3's FundsService: funds receipt + this flow's hook; the
      // invoice follows the match with the decision.
      const result = await FundsService.recordFundsReceived({
        claimId: pid(c, 'id'),
        amountEur: parsed.data.amountEur,
        valueDate: parsed.data.valueDate,
        statementReference: parsed.data.reference ?? null,
        actorId: actorOf(c).id,
        confirmAdditionalPayment: parsed.data.confirmAdditionalPayment,
        notSenderReason: parsed.data.notSenderReason,
        beforeBooking: async (tx) => {
          known = await bookedElsewhere(tx, {
            claimId: pid(c, 'id'),
            ...credit,
            typed: true,
          });
          if (
            known &&
            (mayNotMove || !confirmReassignment || !reassignmentReason)
          )
            throw new KnownElsewhere(known);
        },
        onBooked: async (tx, releaseId) => {
          if (known)
            await auditReassignment(tx, {
              from: known,
              toClaimId: pid(c, 'id'),
              toReleaseId: releaseId,
              ...credit,
              reason: reassignmentReason!,
              actorId: actorOf(c).id,
            });
        },
      });
      return c.json(
        {
          success: true,
          releaseId: result.payoutReleaseId,
          receiptId: result.receipt.id,
          invoiceNumber: result.invoiceNumber,
          amountMismatch: result.amountMismatch,
        },
        201
      );
    } catch (error) {
      if (error instanceof KnownElsewhere) {
        const reason =
          error.known.kind === 'outside'
            ? OUTSIDE_CREDIT
            : error.known.kind === 'returned_line'
              ? 'This credit was already booked once and came back when its release was cancelled.'
              : 'A credit of this amount is already recorded on another case, on the same day, with the same reference or within 60 days.';
        if (mayNotMove)
          return (await denyWithout(c, 'money.reassign', reason)) ?? mayNotMove;
        if (!confirmReassignment)
          return c.json(
            {
              success: false,
              error: `${reason} Confirm the reassignment, with a reason, to record it on this case.`,
              code: 'confirm_reassignment',
              otherClaimId: error.known.claimId,
            },
            409
          );
        return c.json(
          {
            success: false,
            error: 'Give the reason for moving this credit to another case.',
            code: 'reason_required',
          },
          400
        );
      }
      return payoutFail(c, error, 'Admin payout funds');
    }
  }
);

router.put(
  '/claims/:id/deregistration-surcharge',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z
      .object({
        enabled: z.boolean(),
        reason: z.string().trim().max(500).nullish(),
      })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const surcharge = await PayoutFlowService.setDeregistrationSurcharge(
        pid(c, 'id'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, deregistrationSurcharge: surcharge });
    } catch (error) {
      return payoutFail(c, error, 'Admin deregistration surcharge');
    }
  }
);

// Creates the release's invoice in Lexware (or re-runs a pending one).
// Lexware assigns the number; there is no way to enter one by hand.
router.post('/releases/:id/invoice', validateUuidParams('id'), async (c) => {
  try {
    // confirmedAbsent: staff looked in Lexware, the invoice that got no
    // answer is not there.
    const input = z
      .object({ confirmedAbsent: z.boolean().optional() })
      .safeParse((await c.req.json().catch(() => null)) ?? {});
    if (!input.success) return bad(c, input.error.flatten());
    if (input.data.confirmedAbsent) {
      const denied = await denyWithout(c, 'invoices.confirm_absent');
      if (denied) return denied;
    }
    const invoice = await InvoicingService.issueForRelease(
      pid(c, 'id'),
      actorOf(c).id,
      input.data
    );
    return c.json({
      success: true,
      invoice: {
        status: invoice.status,
        invoiceNumber: invoice.invoiceNumber,
        error: invoice.lastError,
      },
    });
  } catch (error) {
    if (error instanceof InvoicingError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    return payoutFail(c, error, 'Admin payout invoice');
  }
});

router.post(
  '/releases/:id/clear-review',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z
      .object({ accountConfirmedAt: z.string().nullable() })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutFlowService.clearReview(
        pid(c, 'id'),
        actorOf(c),
        parsed.data.accountConfirmedAt
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout clear review');
    }
  }
);

/** Managed conversion verified for the client's country and currency. */
router.post(
  '/releases/:id/clear-destination',
  validateUuidParams('id'),
  async (c) => {
    try {
      await PayoutFlowService.clearDestination(pid(c, 'id'), actorOf(c));
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout clear destination');
    }
  }
);

router.post('/releases/:id/match', validateUuidParams('id'), async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      note?: unknown;
      evidenceDocumentId?: unknown;
      decisionId?: unknown;
    };
    const evidence = z
      .string()
      .uuid()
      .nullish()
      .safeParse(body.evidenceDocumentId);
    const decision = z.string().uuid().nullish().safeParse(body.decisionId);
    if (!decision.success)
      return bad(c, { decisionId: 'Decision id required' });
    if (!evidence.success)
      return bad(c, { evidenceDocumentId: 'Document id required' });
    await PayoutFlowService.matchRelease(
      pid(c, 'id'),
      {
        note: typeof body.note === 'string' ? body.note : null,
        evidenceDocumentId: evidence.data ?? null,
        decisionId: decision.data ?? null,
        mayApproveDifference: can(
          await staffRoleOf(c),
          'money.approve_difference'
        ),
      },
      actorOf(c)
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout match release');
  }
});

/** Rejected or withdrawn claim: a manager lets the invitation go out. */
router.post(
  '/releases/:id/invite-anyway',
  validateUuidParams('id'),
  requireCapability('money.approve_difference'),
  async (c) => {
    try {
      const body = (await json(c)) as { reason?: unknown } | null;
      await PayoutFlowService.inviteAnyway(
        pid(c, 'id'),
        { reason: typeof body?.reason === 'string' ? body.reason : '' },
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout invite anyway');
    }
  }
);

router.post(
  '/releases/:id/cancel',
  validateUuidParams('id'),
  requireCapability('money.reassign'),
  async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        reason?: unknown;
      };
      await PayoutFlowService.cancelRelease(
        pid(c, 'id'),
        { reason: typeof body.reason === 'string' ? body.reason : '' },
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout cancel release');
    }
  }
);

router.get('/customer-inputs', async (c) => {
  try {
    return c.json({
      success: true,
      items: await PayoutFlowService.listOpenCustomerInputs(),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout reports');
  }
});

router.post(
  '/customer-inputs/:id/resolve',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z
      .object({ note: z.string().max(2000).nullable().optional() })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await DecisionReportService.resolve(
        pid(c, 'id'),
        parsed.data.note ?? null,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout resolve report');
    }
  }
);

// ---------------- escrow payout controls ----------------

router.get('/claims/:id/escrow', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      ...(await PayoutEscrowService.adminView(pid(c, 'id'))),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin escrow state');
  }
});

const publishSchema = z.object({
  receivedAt: isoDate.nullish(),
  // GPR: required, here or on the record.
  decisionDate: isoDate.nullish(),
  atlaesReceivedAt: isoDate.nullish(),
  reviewBy: isoDate.nullish(),
  recipient: z.enum(DECISION_RECIPIENTS).nullish(),
  // Verified by Vividius; entered together or not at all.
  notificationDate: isoDate.nullish(),
  objectionDeadline: isoDate.nullish(),
  confirmRefundDecision: z.boolean().optional(),
  decisionTypeOverride: z.string().trim().min(5).max(1000).nullish(),
  // Why it is right although it does not fit the case.
  conflictReason: z.string().trim().min(5).max(1000).nullish(),
});

router.post(
  '/claims/:id/decision/:decisionId/publish',
  validateUuidParams('id', 'decisionId'),
  async (c) => {
    const parsed = publishSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const decision = await PayoutFlowService.publishDecision(
        pid(c, 'id'),
        pid(c, 'decisionId'),
        parsed.data,
        actorOf(c)
      );
      const note = await PayoutFlowService.managerMatchNote(pid(c, 'id'));
      return c.json({ success: true, decision, note });
    } catch (error) {
      return payoutFail(c, error, 'Admin publish decision');
    }
  }
);

/** The client uploaded something else; they are asked in the account again. */
router.post(
  '/claims/:id/decision/:decisionId/reject-upload',
  validateUuidParams('id', 'decisionId'),
  async (c) => {
    const parsed = z
      .object({ reason: z.string().trim().min(5).max(1000) })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutFlowService.rejectUpload(
        pid(c, 'id'),
        pid(c, 'decisionId'),
        parsed.data.reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin reject decision upload');
    }
  }
);

router.put('/claims/:id/hold', validateUuidParams('id'), async (c) => {
  const parsed = z
    .object({ reason: z.string().trim().max(1000).nullable() })
    .safeParse(await json(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  // Anyone may set a hold; an empty reason lifts it.
  if (!parsed.data.reason) {
    const denied = await denyWithout(c, 'payout_hold.release');
    if (denied) return denied;
  }
  try {
    await PayoutEscrowService.setPayoutHold(
      pid(c, 'id'),
      parsed.data.reason,
      actorOf(c)
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout hold');
  }
});

router.put('/claims/:id/contact-pause', validateUuidParams('id'), async (c) => {
  const parsed = z
    .object({
      reason: z.string().trim().min(1).max(1000),
      nextContactDate: isoDate.nullish(),
    })
    .nullable()
    .safeParse(await json(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    await PayoutEscrowService.setContactPause(
      pid(c, 'id'),
      parsed.data
        ? {
            reason: parsed.data.reason,
            nextContactDate: parsed.data.nextContactDate ?? null,
          }
        : null,
      actorOf(c)
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Admin contact pause');
  }
});

router.put(
  '/claims/:id/decision-direct',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z.object({ direct: z.boolean() }).safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.setDecisionDirectToClient(
        pid(c, 'id'),
        parsed.data.direct,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin decision direct to client');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/onward',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    try {
      const form = await c.req.formData();
      const str = (k: string) => {
        const v = form.get(k);
        return typeof v === 'string' && v.trim() ? v.trim() : null;
      };
      const amountRaw = str('amount');
      const amount = amountRaw ? Number(amountRaw.replace(',', '.')) : null;
      if (amount !== null && !(amount > 0)) return bad(c, { amount: 'number' });
      const receipt = form.get('receipt');
      const manager = !(await denyWithout(c, 'payout_hold.release'));
      const row = await PayoutEscrowService.recordOnwardTransfer(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        {
          amount,
          currency: str('currency'),
          transferDate: str('transferDate'),
          expectedArrival: str('expectedArrival'),
          receipt: receipt && typeof receipt !== 'string' ? receipt : null,
          ...(manager
            ? { correction: { reason: str('reason')?.slice(0, 1000) ?? null } }
            : {}),
        },
        actorOf(c)
      );
      return c.json({ success: true, releaseId: row.id });
    } catch (error) {
      return payoutFail(c, error, 'Admin onward transfer');
    }
  }
);

router.put(
  '/claims/:id/releases/:releaseId/arrival',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = z
      .object({ date: isoDate.nullable() })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.setExpectedArrival(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.date,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin expected arrival');
    }
  }
);

router.put(
  '/claims/:id/releases/:releaseId/delay',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = z
      .object({ reason: z.string().max(400), updateBy: isoDate })
      .nullable()
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.setDelay(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout delay');
    }
  }
);

const reasonSchema = z.object({ reason: z.string().trim().min(1).max(500) });

router.post(
  '/claims/:id/releases/:releaseId/onward-returned',
  blankTypedText,
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = reasonSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.onwardReturned(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin onward returned');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/confirmations',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    try {
      const form = await c.req.formData();
      const str = (k: string) => {
        const v = form.get(k);
        return typeof v === 'string' && v.trim() ? v.trim() : null;
      };
      const num = (k: string) => {
        const v = str(k);
        return v === null ? null : Number(v.replace(',', '.'));
      };
      const file = form.get('file');
      const id = await PayoutEscrowService.addConfirmation(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        {
          part: num('part') ?? 1,
          amount: num('amount'),
          currency: str('currency'),
          reference: str('reference'),
          transferDate: str('transferDate'),
          rate: num('rate'),
          chargesEur: num('chargesEur'),
          file: file && typeof file !== 'string' ? file : null,
        },
        actorOf(c)
      );
      return c.json({ success: true, id });
    } catch (error) {
      return payoutFail(c, error, 'Admin payment confirmation');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/confirmations/:confirmationId/publish',
  validateUuidParams('id', 'releaseId', 'confirmationId'),
  async (c) => {
    try {
      await PayoutEscrowService.publishConfirmation(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        pid(c, 'confirmationId'),
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin publish confirmation');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/confirmations/:confirmationId/withdraw',
  validateUuidParams('id', 'releaseId', 'confirmationId'),
  async (c) => {
    const parsed = reasonSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.withdrawConfirmation(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        pid(c, 'confirmationId'),
        parsed.data.reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin withdraw confirmation');
    }
  }
);

// Handover v1.6 §7 / H02: customer service records the client's answer
// (Record receipt / Mark as not received) and the investigation's updates.
const staffReceiptSchema = z.object({
  status: z.enum(['confirmed', 'not_received']),
  source: z.enum(['account', 'email', 'phone', 'other']).optional(),
  problem: z.enum(['not_received', 'returned', 'other']).optional(),
  note: z.string().max(500).optional(),
});

router.post(
  '/claims/:id/releases/:releaseId/receipt',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = staffReceiptSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const { status, ...input } = parsed.data;
      await PayoutEscrowService.staffReceipt(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        status,
        input,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout receipt');
    }
  }
);

const followUpSchema = z.object({
  note: z.string().max(900).optional(),
  traceRequested: z.boolean().optional(),
  nextFollowUpOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  owner: z.string().max(100).optional(),
});

router.post(
  '/claims/:id/releases/:releaseId/follow-up',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = followUpSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.logFollowUp(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout follow-up');
    }
  }
);

// Handover v1.6: the platform's payment summary (retry, replace, withdraw).
router.post(
  '/claims/:id/releases/:releaseId/summary',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const body = (await json(c)) as { reason?: unknown } | null;
    const reason =
      body && typeof body.reason === 'string'
        ? body.reason.slice(0, 300)
        : null;
    try {
      await PayoutEscrowService.createSummary(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin payment summary');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/summary/withdraw',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = reasonSchema.safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await PayoutEscrowService.withdrawSummary(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin withdraw payment summary');
    }
  }
);

router.get('/tasks', async (c) => {
  try {
    const rows = await PayoutEmailService.tasks({ open: true });
    return c.json({
      success: true,
      items: rows.map(({ task, firstName, lastName }) => ({
        id: task.id,
        claimId: task.claimId,
        client: [firstName, lastName].filter(Boolean).join(' ') || null,
        kind: task.kind,
        label: PAYOUT_TASK_LABELS[task.kind as PayoutTaskKind] ?? task.kind,
        urgent: task.urgent,
        detail: task.detail,
        createdAt: task.createdAt ? task.createdAt.toISOString() : null,
      })),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout tasks');
  }
});

// Payout e-mails "sending" for more than an hour: the page behind the task.
router.get('/stuck-emails', async (c) => {
  try {
    return c.json({ success: true, ...(await listStuckEmails()) });
  } catch (error) {
    return payoutFail(c, error, 'Admin stuck payout e-mails');
  }
});

router.post('/tasks/:id/resolve', validateUuidParams('id'), async (c) => {
  const parsed = z
    .object({ note: z.string().trim().max(2000).nullish() })
    .safeParse(await json(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    if (await RefundDocumentsService.closesItself(pid(c, 'id')))
      return c.json(
        {
          success: false,
          error:
            'This task closes when the missing item is matched. Record a follow-up under Claims → Missing funds or Bescheid.',
        },
        409
      );
    const ok = await PayoutEmailService.resolveTask(
      pid(c, 'id'),
      actorOf(c).id,
      parsed.data.note ?? null
    );
    if (!ok) return c.json({ success: false, error: 'Task not open' }, 409);
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Admin resolve payout task');
  }
});

// Handover v1.6 H01: every signed GPR payout for customer service.
router.get('/overview', async (c) => {
  try {
    return c.json({ success: true, ...(await PayoutOverviewService.list()) });
  } catch (error) {
    return payoutFail(c, error, 'Admin payouts overview');
  }
});

/** The three counters alone: the menu asks for them every minute. */
router.get('/overview/counts', async (c) => {
  try {
    const { counts } = await PayoutOverviewService.list();
    return c.json({ success: true, counts });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout counters');
  }
});

router.get('/outstanding', async (c) => {
  try {
    return c.json({ success: true, ...(await RefundDocumentsService.list()) });
  } catch (error) {
    return payoutFail(c, error, 'Admin outstanding refund documents');
  }
});

// Less arrived than the decision pays out, and no task follows the rest.
router.get('/outstanding/partial', async (c) => {
  try {
    return c.json({ success: true, items: await partialPayments() });
  } catch (error) {
    return payoutFail(c, error, 'Admin partial payments');
  }
});

router.post(
  '/outstanding/partial/:id/:releaseId/task',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    try {
      const opened = await followUpPartial(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        actorOf(c).id
      );
      return opened
        ? c.json({ success: true })
        : c.json(
            {
              success: false,
              error: 'This payment is no longer in the list. Please reload.',
            },
            409
          );
    } catch (error) {
      return payoutFail(c, error, 'Admin partial payment task');
    }
  }
);

router.get('/outstanding/count', async (c) => {
  try {
    return c.json({
      success: true,
      due: await RefundDocumentsService.dueCount(),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin outstanding refund documents count');
  }
});

router.post(
  '/outstanding/:id/follow-up',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z
      .object({
        key: z.string().min(1).max(200),
        action: z.string().trim().max(1000).nullish(),
        owner: z.string().trim().max(100).nullish(),
        nextFollowUpOn: isoDate.nullish(),
      })
      .safeParse(await json(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await RefundDocumentsService.record(
        pid(c, 'id'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      if (error instanceof RefundDocumentsError)
        return c.json({ success: false, error: error.message }, error.status);
      return payoutFail(c, error, 'Admin refund follow-up');
    }
  }
);

export default router;
