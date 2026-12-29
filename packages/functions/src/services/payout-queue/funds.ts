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
 *  3. Invoice in Lexoffice; the number goes onto the claim and the release
 *     before the client can sign the ZE.
 */

import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  type FundsReceiptRow,
} from '../../drizzle/schema/payout-queue';
import type { FeeSplit } from '../drv-pack/fee';
import { payoutFeeConfig } from './config';
import { InvoicingService } from '../invoicing';
import { isAmountMismatch } from './lines';
import { notifyPayoutFlowFundsRecorded } from './hooks';
import {
  needsInvoice,
  PayoutFlowError,
  PayoutFlowService,
  splitReceivedFunds,
  UPLOAD_REJECTED,
} from '../payout-flow';
import { awardState } from '../payout-flow/additional-award';
import { readinessGated } from '../payout-flow/readiness';
import { DIRECT_ROUTE_NO_ESCROW, isDirectDrvRefund } from '../drv-pack/route';

export { isAmountMismatch };

export interface RecordFundsInput {
  claimId: string;
  amountEur: number;
  valueDate: string; // YYYY-MM-DD
  statementLineId?: string | null;
  statementReference?: string | null;
  actorId?: string | null;
  /** Admin only: a further payment, not the same money recorded again. */
  confirmAdditionalPayment?: boolean;
}

export interface RecordFundsResult {
  receipt: FundsReceiptRow;
  split: FeeSplit;
  payoutReleaseId: string;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  amountMismatch: boolean;
}

export class FundsService {
  static async recordFundsReceived(
    input: RecordFundsInput
  ): Promise<RecordFundsResult> {
    const [claim] = await db
      .select({
        id: claimsTable.id,
        deregistrationSurcharge: claimsTable.deregistrationSurcharge,
        handlingRoute: claimsTable.handlingRoute,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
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

    const cfg = payoutFeeConfig();
    // The same split the release gets: earlier payouts are not touched by
    // recording these funds.
    const earlier = await PayoutFlowService.releases(claim.id);
    const { split } = splitReceivedFunds(claim, earlier, input.amountEur);

    const [decision] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claim.id),
          ne(payoutDecisions.source, UPLOAD_REJECTED)
        )
      )
      .orderBy(desc(payoutDecisions.createdAt))
      .limit(1);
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

    // Release flow first: it validates the event and owns the client side.
    const payoutReleaseId = await notifyPayoutFlowFundsRecorded({
      claimId: claim.id,
      amountReceivedEur: split.amountReceived,
      valueDate: input.valueDate,
      statementReference: input.statementReference ?? null,
      actorId: input.actorId ?? null,
      confirmAdditionalPayment: input.confirmAdditionalPayment ?? false,
    });

    const [receipt] = await db
      .insert(fundsReceipts)
      .values({
        claimId: claim.id,
        statementLineId: input.statementLineId ?? null,
        payoutReleaseId,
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

    // Invoice (Lexoffice) — the number must exist before the ZE.
    let invoiceNumber: string | null = null;
    let invoiceStatus: string | null = null;
    // None for an additional refund once the fee cap is used up.
    const [release] = (await PayoutFlowService.releases(claim.id)).filter(
      (r) => r.id === payoutReleaseId
    );
    try {
      if (!release || needsInvoice(release)) {
        const inv = await InvoicingService.createForReceipt(
          receipt.id,
          input.actorId ?? null
        );
        invoiceNumber = inv.invoiceNumber;
        invoiceStatus = inv.status;
      }
    } catch (error) {
      logger.error('[Funds] invoice step failed', toErrorMeta(error));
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
}
