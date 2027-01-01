/**
 * E1 "Funds received" from the statement upload (platform brief Part 2):
 * amount and value date from the statement are authoritative.
 *
 *  1. funds_receipts row: statement origin + frozen fee split
 *     (computeFeeSplit incl. the small-refund rule; an additional refund is
 *     reconciled with the fees already charged) + the Bescheid amount
 *     at that moment and the mismatch flag (snapshot for reconciliation).
 *  2. PayoutFlowService.onFundsRecorded (stream P1): release row, small-
 *     refund / mismatch flags on the claim, ClientUpdatesService
 *     .onFundsReceived, A1/A3 e-mail (gpr-payout/notifications templates,
 *     sent once per event).
 *     Release, receipt and the statement line's status are written in one
 *     transaction: funds are booked completely or not at all, and a
 *     statement line is booked at most once.
 *  3. Invoice in Lexoffice once the funds are matched to the published
 *     decision (payout-flow, both arrival orders). Cases that do not wait
 *     for the match (CompanyPension) are invoiced right here. The number
 *     goes onto the claim and the release before the client can sign.
 */

import { and, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  statementLines,
  type FundsReceiptRow,
  type StatementLineRow,
  type StatementLineStatus,
} from '../../drizzle/schema/payout-queue';
import type { FeeSplit } from '../drv-pack/fee';
import { payoutFeeConfig } from './config';
import { InvoicingService } from '../invoicing';
import { isAmountMismatch } from './lines';
import { lockCredit } from './booked-elsewhere';
import { notifyPayoutFlowFundsRecorded } from './hooks';
import { blankBankDetails } from '../old-process/bank-details';
import {
  belongsToSender,
  oldProcessBlock,
  twiceInForce,
} from '../old-process/blocks';
import { StaffRolesService } from '../staff-roles';
import {
  PayoutFlowError,
  PayoutFlowService,
  splitReceivedFunds,
} from '../payout-flow';
import { awardState } from '../payout-flow/additional-award';
import { latestFirst } from '../payout-flow/decision-order';
import { readinessGated } from '../payout-flow/readiness';
import { DIRECT_ROUTE_NO_ESCROW, isDirectDrvRefund } from '../drv-pack/route';
import { lockedTerms, needsTermsCheck } from '../payout-customers/gate';
import {
  TERMS_CHECK_REQUIRED,
  TERMS_CHECK_TEXT,
  TERMS_LOCKED,
  TERMS_LOCKED_TEXT,
  type BookingTerms,
} from '../payout-customers/terms';

export { isAmountMismatch };

/** PayoutFlowError code: the line needs no booking (any more). */
export const LINE_RESOLVED = 'statement_line_resolved';

export interface RecordFundsInput {
  claimId: string;
  amountEur: number;
  valueDate: string; // YYYY-MM-DD
  statementLineId?: string | null;
  /**
   * The line is taken only from one of these states (someone else may have
   * resolved it meanwhile) and gets `set` together with the booking.
   */
  statementLine?: {
    from: StatementLineStatus[];
    /** Automatic booking: only while the line is still marked for it. */
    started?: boolean;
    set: Partial<Omit<StatementLineRow, 'id'>>;
  };
  statementReference?: string | null;
  actorId?: string | null;
  /**
   * Typed in by hand on a case with money that belongs to the sender: why a
   * manager is sure that this credit is not that money.
   */
  notSenderReason?: string | null;
  /** Admin only: a further payment, not the same money recorded again. */
  confirmAdditionalPayment?: boolean;
  /**
   * Staff decided that an identical credit is a second payment, although
   * it carries the reference of one already recorded (statement import).
   */
  confirmSeparatePayment?: boolean;
  /** Checked in this same booking (services/payout-customers). */
  terms?: BookingTerms | null;
  /**
   * Run in the transaction of the booking; a throw undoes it. While they
   * run nobody else books the same amount for the firm, so what
   * `beforeBooking` finds still holds when the funds are written. Only `tx`
   * may be used inside, never the global connection or an outside service.
   */
  beforeBooking?: (tx: any) => Promise<void>;
  onBooked?: (tx: any, releaseId: string) => Promise<void>;
}

export interface RecordFundsResult {
  receipt: FundsReceiptRow;
  split: FeeSplit;
  payoutReleaseId: string;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  amountMismatch: boolean;
}

export const SENDER_MONEY_ON_CASE =
  'This case has money that belongs to the sender. A manager must confirm that this credit is not that money.';

export class FundsService {
  static async recordFundsReceived(
    input: RecordFundsInput
  ): Promise<RecordFundsResult> {
    const [claim] = await db
      .select({
        id: claimsTable.id,
        deregistrationSurcharge: claimsTable.deregistrationSurcharge,
        lawFirmId: claimsTable.lawFirmId,
        handlingRoute: claimsTable.handlingRoute,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
        payoutOnly: claimsTable.payoutOnly,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, input.claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');
    // Direct client submission: the DRV pays the client, so no funds
    // receipt, release, invoice or ZE is created here (statement lines for
    // such a case stay unmatched with this message).
    if (isDirectDrvRefund(claim))
      throw new PayoutFlowError(DIRECT_ROUTE_NO_ESCROW, 409, 'direct_route');

    const terms =
      input.terms ?? (claim.payoutOnly ? await lockedTerms(claim.id) : null);
    const cfg = { ...payoutFeeConfig(), ...terms?.config };
    // The same split the release gets: earlier payouts are not touched by
    // recording these funds.
    const earlier = await PayoutFlowService.releases(claim.id);
    const { split } = splitReceivedFunds(
      claim,
      earlier,
      input.amountEur,
      terms
    );

    const onFile = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claim.id),
          ne(payoutDecisions.source, UPLOAD_REJECTED)
        )
      )
      .orderBy(desc(payoutDecisions.createdAt));
    const [decision] = readinessGated(claim) ? latestFirst(onFile) : onFile;
    const decisionAmount =
      decision?.refundAmountEur != null
        ? Number(decision.refundAmountEur)
        : null;
    // Additional refund: compare with what the decision newly awards.
    const payable =
      decision && readinessGated(claim)
        ? awardState(decision, earlier).payableEur
        : decisionAmount;
    const amountMismatch = isAmountMismatch(payable, split.amountReceived);

    const notSenderReason =
      blankBankDetails(input.notSenderReason?.trim() ?? '') || null;
    // Read before the booking: nothing else may run inside it.
    const manager =
      !input.statementLineId &&
      !!input.actorId &&
      (await StaffRolesService.staffCan(input.actorId, 'money.reassign'));
    let ruledOut = false;

    // Release flow first: it validates the event and owns the client side.
    // The receipt is part of its transaction.
    let booked: FundsReceiptRow | null = null;
    const payoutReleaseId = await notifyPayoutFlowFundsRecorded({
      claimId: claim.id,
      amountReceivedEur: split.amountReceived,
      valueDate: input.valueDate,
      statementReference: input.statementReference ?? null,
      actorId: input.actorId ?? null,
      confirmAdditionalPayment: input.confirmAdditionalPayment ?? false,
      confirmSeparatePayment: input.confirmSeparatePayment ?? false,
      fromStatement: !!input.statementLineId,
      terms,
      beforeBooking: async (tx) => {
        await lockCredit(tx, claim.lawFirmId, split.amountReceived);
        // Paid by the process before the platform? A manager decides first.
        const listed =
          readinessGated(claim) && (await oldProcessBlock(tx, claim.id));
        if (listed) throw new PayoutFlowError(listed, 409, 'old_process_open');
        // The second payment of a sender funds no payout, on no case.
        const theirs =
          (input.statementLineId || readinessGated(claim)) &&
          (await belongsToSender(tx, {
            claimId: claim.id,
            lineId: input.statementLineId ?? null,
            amountEur: split.amountReceived,
            valueDate: input.valueDate,
          }));
        if (theirs) throw new PayoutFlowError(theirs, 409, 'belongs_to_sender');
        // A slip in the amount or the day would hide it from the check above.
        ruledOut =
          !input.statementLineId &&
          readinessGated(claim) &&
          (await twiceInForce(tx, claim.id)).length > 0;
        if (ruledOut && !manager)
          throw new PayoutFlowError(
            SENDER_MONEY_ON_CASE,
            403,
            'role_forbidden'
          );
        if (ruledOut && !notSenderReason)
          throw new PayoutFlowError(
            `${SENDER_MONEY_ON_CASE} Enter the reason.`,
            400,
            'not_sender_reason_required'
          );
        // Also for a match the statement import made by itself.
        const needed = await needsTermsCheck(tx, claim.id);
        if (needed && !input.terms)
          throw new PayoutFlowError(
            TERMS_CHECK_TEXT,
            409,
            TERMS_CHECK_REQUIRED
          );
        if (input.terms && !needed)
          throw new PayoutFlowError(TERMS_LOCKED_TEXT, 409, TERMS_LOCKED);
        await input.beforeBooking?.(tx);
        if (input.statementLineId)
          await this.takeStatementLine(
            tx,
            input.statementLineId,
            input.statementLine
          );
      },
      onBooked: async (tx, releaseId) => {
        const [row] = await tx
          .insert(fundsReceipts)
          .values({
            claimId: claim.id,
            statementLineId: input.statementLineId ?? null,
            payoutReleaseId: releaseId,
            amountReceived: split.amountReceived.toFixed(2),
            valueDate: input.valueDate,
            fee: split.fee.toFixed(2),
            feeCapped: split.capped,
            smallRefund: split.smallRefund,
            lawFirmFee: split.lawFirmFee.toFixed(2),
            atlaesShare: split.atlaesShare.toFixed(2),
            clientAmount: split.clientAmount.toFixed(2),
            deregistrationSurcharge: split.deregistrationSurcharge.toFixed(2),
            feeConfig: cfg,
            decisionAmount:
              decisionAmount != null ? decisionAmount.toFixed(2) : null,
            amountMismatch,
            recordedBy: input.actorId ?? null,
          })
          .returning();
        booked = row;
        if (ruledOut)
          await tx.insert(auditLogs).values({
            userId: input.actorId,
            action: 'funds_not_sender_money_confirmed',
            resource: 'claim',
            resourceId: claim.id,
            details: {
              payoutReleaseId: releaseId,
              amountReceived: split.amountReceived,
              valueDate: input.valueDate,
              reason: notSenderReason,
            },
          });
        await input.onBooked?.(tx, releaseId);
      },
    });
    if (!booked) throw new Error('Funds receipt was not written');
    const receipt: FundsReceiptRow = booked;

    await db.insert(auditLogs).values({
      userId: input.actorId ?? null,
      action: 'funds_received',
      resource: 'claim',
      resourceId: claim.id,
      details: {
        receiptId: receipt.id,
        payoutReleaseId,
        statementLineId: input.statementLineId ?? null,
        amountReceived: split.amountReceived,
        valueDate: input.valueDate,
        fee: split.fee,
        capped: split.capped,
        smallRefund: split.smallRefund,
        atlaesShare: split.atlaesShare,
        lawFirmFee: split.lawFirmFee,
        clientAmount: split.clientAmount,
        deregistrationSurcharge: split.deregistrationSurcharge,
        decisionAmount,
        amountMismatch,
      },
    });

    // GPR: created by the match (payout-flow), now or when the decision
    // arrives. Everything else does not wait for one.
    let invoiceNumber: string | null = null;
    let invoiceStatus: string | null = null;
    if (!readinessGated(claim))
      try {
        await InvoicingService.createForRelease(
          payoutReleaseId,
          input.actorId ?? null
        );
      } catch (error) {
        logger.error('[Funds] invoice step failed', toErrorMeta(error));
        // The daily check does not cover these: ATLAES has to know.
        await InvoicingService.alertMissing(
          payoutReleaseId,
          error instanceof Error ? error.message : 'error'
        );
      }
    try {
      const [inv] = await db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.fundsReceiptId, receipt.id),
            eq(invoices.kind, 'invoice'),
            ne(invoices.status, 'cancelled')
          )
        )
        .orderBy(desc(invoices.createdAt))
        .limit(1);
      invoiceNumber = inv?.invoiceNumber ?? null;
      invoiceStatus = inv?.status ?? null;
    } catch (error) {
      logger.error('[Funds] reading the invoice failed', toErrorMeta(error));
    }

    return {
      receipt,
      split,
      payoutReleaseId,
      invoiceNumber,
      invoiceStatus,
      amountMismatch,
    };
  }
  /** Locks the line and refuses one that is booked or resolved already. */
  private static async takeStatementLine(
    tx: any,
    lineId: string,
    take: RecordFundsInput['statementLine']
  ): Promise<void> {
    await tx
      .select({ id: statementLines.id })
      .from(statementLines)
      .where(eq(statementLines.id, lineId))
      .for('update');
    const [receipt] = await tx
      .select({ id: fundsReceipts.id })
      .from(fundsReceipts)
      .where(eq(fundsReceipts.statementLineId, lineId))
      .limit(1);
    if (receipt)
      throw new PayoutFlowError(
        'The funds of this statement line are already booked',
        409,
        LINE_RESOLVED
      );
    if (!take) return;
    const [line] = await tx
      .update(statementLines)
      .set(take.set)
      .where(
        and(
          eq(statementLines.id, lineId),
          inArray(statementLines.status, take.from),
          take.started ? isNotNull(statementLines.bookingStartedAt) : undefined
        )
      )
      .returning({ id: statementLines.id });
    if (!line)
      throw new PayoutFlowError(
        'This statement line was already resolved',
        409,
        LINE_RESOLVED
      );
  }
}
