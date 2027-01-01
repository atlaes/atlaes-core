/**
 * Where a signed payout stands, as the client sees it.
 *
 * GPR (spec v1.5, screens 5 and 6) tells the law firm's release, the
 * payment partner's onward transfer and the published confirmation apart,
 * and shows an expected arrival only when staff entered one from the
 * evidence. CompanyPension keeps the 30 Oct 2026 stages and estimate.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import type { payoutReleases } from '../../drizzle/schema/payout';
import { accountEnding, productOf } from '../payout-emails';
import { expectedArrival } from '../payout-emails/planner';
import { OpsSettingsService } from '../ops-settings';
import { clientTransfer } from '../payout-queue/lines';
import {
  activeDelay,
  fullyConfirmed,
  PayoutConfirmationService,
  type ConfirmationRow,
  type PayoutDelay,
} from './confirmations';
import { todayBerlin, type IsoDate } from './deadlines';
import { clientDueEur } from './due';
import { PayoutSummaryService } from './summary';
import type { PayoutRouteCode } from './providers';

type ClaimRow = typeof claimsTable.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

export interface ClientConfirmationView {
  part: number;
  amount: number;
  currency: string;
  reference: string;
  transferDate: IsoDate;
  /** Managed conversion: destination units per euro. */
  rate: number | null;
  chargesEur: number | null;
  /** v1.6 §7: proof of payment, next to the payment summary. */
  proof: boolean;
}

export interface ClientTransferView {
  releaseId: string;
  route: PayoutRouteCode | null;
  /**
   * queued → part_sent (direct payment, second part open) → sent;
   * managed conversion: queued → funding (partner has the euros) → sent.
   */
  stage: 'queued' | 'part_sent' | 'funding' | 'sent';
  sentOn: IsoDate | null;
  amountSent: number | null;
  currency: string;
  expectedArrival: IsoDate | null;
  /** A file the client may download (GPR: only once published). */
  hasReceipt: boolean;
  receiptStatus: string | null;
  signedAt: string | null;
  /** Euros of the payout (managed: the amount converted). */
  amountEur: number;
  /** Not in it: missing after a transfer came back. 0 = nothing. */
  notReturnedEur: number;
  bank: string | null;
  accountEnding: string | null;
  fundedOn: IsoDate | null;
  /** Direct payments: one entry per transfer. */
  parts: {
    part: number;
    amount: number;
    sentOn: IsoDate | null;
    reference: string | null;
  }[];
  /** Published confirmations only. */
  confirmations: ClientConfirmationView[];
  /**
   * Handover v1.6: the platform saved the payment summary (direct) or the
   * exchange and payment summary (managed conversion) in the account.
   */
  summary: 'payment' | 'exchange_payment' | null;
  /** Every transfer is confirmed; the day the last one was published. */
  confirmed: boolean;
  confirmedOn: IsoDate | null;
  receiptStatusOn: IsoDate | null;
  /** Currency of the client's account. */
  payoutCurrency: string | null;
  delay: PayoutDelay | null;
}

export const confirmationView = (
  c: ConfirmationRow
): ClientConfirmationView => ({
  part: c.part,
  amount: Number(c.amount),
  currency: c.currency,
  reference: c.reference,
  transferDate: c.transferDate,
  rate: c.rate === null ? null : Number(c.rate),
  chargesEur: c.chargesEur === null ? null : Number(c.chargesEur),
  proof: c.proof,
});

export async function clientTransferView(
  claim: ClaimRow,
  r: ReleaseRow,
  gated: boolean,
  /** GPR payouts of the 30 Oct flow already gave the client the receipt. */
  receiptShared: boolean
): Promise<ClientTransferView> {
  const t = clientTransfer(
    await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, r.id))
  );
  const paidOn = t?.completedOn ?? null;
  const route = (r.route as PayoutRouteCode | null) ?? null;
  const stage: ClientTransferView['stage'] =
    route === 'B'
      ? r.onwardTransferDate
        ? 'sent'
        : paidOn
          ? 'funding'
          : 'queued'
      : paidOn
        ? 'sent'
        : gated && (t?.sent ?? 0) > 0
          ? 'part_sent'
          : 'queued';
  const sent = stage === 'sent';
  const published = gated
    ? (await PayoutConfirmationService.forReleases([r.id])).filter(
        (c) => c.publishedAt
      )
    : [];

  const [summaryRow] = gated
    ? (await PayoutSummaryService.live([r.id])).filter(
        (x) => x.status === 'ready'
      )
    : [];
  const confirmed = gated && (!!summaryRow || fullyConfirmed(r, t, published));

  let arrival: IsoDate | null = null;
  if (gated) {
    if (sent || stage === 'part_sent') arrival = r.expectedArrivalDate ?? null;
  } else if (sent) {
    const timers = (await OpsSettingsService.payoutTimers())[productOf(claim)];
    const own = r.expectedArrivalDate ?? null;
    arrival = expectedArrival(
      {
        route,
        clientLinePaidOn: paidOn,
        onward: { expectedArrival: route === 'B' ? own : null },
        expectedArrival: route === 'B' ? null : own,
      },
      timers,
      await OpsSettingsService.closures()
    );
  }

  return {
    releaseId: r.id,
    route,
    stage,
    sentOn: sent
      ? route === 'B'
        ? (r.onwardTransferDate ?? null)
        : paidOn
      : null,
    amountSent: sent
      ? route === 'B'
        ? r.onwardAmount !== null
          ? Number(r.onwardAmount)
          : null
        : (t?.total ?? null)
      : stage === 'part_sent'
        ? (t?.sent ?? null)
        : null,
    currency:
      route === 'B' && sent
        ? (r.onwardCurrency ?? r.account?.currency ?? 'EUR')
        : 'EUR',
    expectedArrival: arrival,
    hasReceipt: gated
      ? !!summaryRow ||
        published.length > 0 ||
        (receiptShared && !!r.onwardReceiptDocumentId)
      : !!r.onwardReceiptDocumentId,
    receiptStatus: r.receiptStatus ?? null,
    signedAt: r.signedAt ? r.signedAt.toISOString() : null,
    amountEur: clientDueEur(r),
    notReturnedEur: Number(r.returnShortfallEur ?? 0),
    bank: r.account?.bank || null,
    accountEnding: accountEnding(r.account ?? null),
    fundedOn: route === 'B' ? paidOn : null,
    parts:
      route === 'B'
        ? []
        : (t?.parts ?? []).map((p) => ({
            part: p.part,
            amount: p.amount,
            sentOn: p.paidOn,
            reference: p.paidOn ? p.reference : null,
          })),
    confirmations: published.map(confirmationView),
    summary: summaryRow
      ? (summaryRow.kind as 'payment' | 'exchange_payment')
      : null,
    confirmed,
    confirmedOn: summaryRow?.readyAt
      ? todayBerlin(summaryRow.readyAt)
      : confirmed
        ? (published
            .map((c) => todayBerlin(c.publishedAt!))
            .sort()
            .pop() ?? null)
        : null,
    receiptStatusOn: r.receiptStatusAt ? todayBerlin(r.receiptStatusAt) : null,
    payoutCurrency: r.account?.currency ?? null,
    delay:
      gated && (!sent || r.receiptStatus === 'not_received')
        ? activeDelay(r)
        : null,
  };
}
