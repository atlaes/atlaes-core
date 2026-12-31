/**
 * What the open orders are still expected to bring (launch handover ch. 12,
 * "Show estimated pipeline value"). Per order: the refund of the whole case,
 * minus what was invoiced already, and the ATLAES share of the rest under
 * the fee rules of the payout itself (drv-pack/fee.ts), without VAT. Pure.
 *
 * Where the refund comes from, the first that is there:
 *   1. staff      the amount a manager entered, with a reason
 *   2. decision   the published decision of the pension office
 *   3. received   the credits on the case, without a decision yet
 *   4. check      the client's own estimate in the eligibility check
 *   5. calculator the result of the old calculator linked to the case
 * Without any of them the order has no estimate: it is counted and listed
 * as such, never as zero.
 */

import {
  computeFeeSplit,
  deregistrationSurchargeFor,
  type FeeConfig,
} from '../drv-pack/fee';
import type { IsoDate } from '../payout-flow/deadlines';
import { awardFigures } from '../payout-flow/additional-award';
import { netCents, sum, toCents, type Cents } from './money';

export const ESTIMATE_BASES = [
  'staff',
  'decision',
  'received',
  'check',
  'calculator',
] as const;
export type EstimateBasis = (typeof ESTIMATE_BASES)[number];

export interface Estimate {
  basis: EstimateBasis;
  /** The refund of the whole case. */
  totalCents: Cents;
  /** Day the value is from. */
  on: IsoDate | null;
}

export interface DecisionFacts {
  id: string;
  refundAmountEur: string | null;
  awardBasis: string | null;
  priorAwardEur: string | null;
  on: IsoDate | null;
}

export interface ReceiptFacts {
  id: string;
  amountCents: Cents;
  feeCents: Cents;
  firmCents: Cents;
  atlaesCents: Cents;
  surchargeCents: Cents;
  on: IsoDate;
  invoiced: boolean;
}

export interface OrderFacts {
  claimId: string;
  claimant: string;
  caseRef: string | null;
  orderedOn: IsoDate | null;
  /** placements.ts */
  group: PipelineGroup;
  /** A future order: the day it can first be filed. */
  fileFrom: IsoDate | null;
  /** The client files alone and no law firm is paid. */
  direct: boolean;
  deregistration: boolean;
  staff: { amountEur: string; on: IsoDate; reason: string } | null;
  /** Published ones, newest first. */
  decisions: DecisionFacts[];
  receipts: ReceiptFacts[];
  check: { amountEur: number; on: IsoDate } | null;
  calculator: { amountEur: string; on: IsoDate | null } | null;
}

export type PipelineGroup = 'active' | 'future';

export interface PipelineOrder {
  claimId: string;
  claimant: string;
  caseRef: string | null;
  orderedOn: IsoDate | null;
  fileFrom: IsoDate | null;
  group: PipelineGroup;
  estimate: Estimate | null;
  /** The staff value in force, for the form. */
  staff: OrderFacts['staff'];
  receivedCents: Cents;
  invoicedCents: Cents;
  /** null without an estimate. */
  remainingRefundCents: Cents | null;
  remainingRevenueCents: Cents | null;
}

export interface PipelineTerms {
  fee: FeeConfig;
  taxRatePercent: number;
  /** What ATLAES invoices: its share, or the whole fee. */
  invoicedPart: 'atlaes_share' | 'fee';
}

/** The awarded refund of the case; null while it is unclear. */
function awarded(decisions: DecisionFacts[]): Estimate | null {
  const [last] = decisions;
  if (!last) return null;
  const figures = awardFigures(last);
  const amounts = new Set(decisions.map((d) => toCents(d.refundAmountEur)));
  const totalCents = figures
    ? toCents(figures.totalEur)
    : // A second decision without a word on what its amount is.
      amounts.size === 1
      ? toCents(last.refundAmountEur)
      : 0;
  return totalCents > 0 ? { basis: 'decision', totalCents, on: last.on } : null;
}

export function estimateOf(o: OrderFacts): Estimate | null {
  const received = sum(o.receipts.map((r) => r.amountCents));
  const of = (
    basis: EstimateBasis,
    v: { amountEur: string | number; on: IsoDate | null } | null
  ): Estimate | null =>
    v && toCents(v.amountEur) > 0
      ? { basis, totalCents: toCents(v.amountEur), on: v.on }
      : null;
  const known =
    of('staff', o.staff) ??
    awarded(o.decisions) ??
    (received
      ? {
          basis: 'received' as const,
          totalCents: received,
          on: o.receipts.reduce((a, r) => (r.on > a ? r.on : a), ''),
        }
      : // Decided, but unclear: the client's guess says less.
        o.decisions.some((d) => toCents(d.refundAmountEur) > 0)
        ? null
        : (of('check', o.check) ?? of('calculator', o.calculator)));
  // What arrived is a fact and never less than the estimate.
  return (
    known && { ...known, totalCents: Math.max(known.totalCents, received) }
  );
}

/** null: nothing is left to invoice, so nothing is expected any more. */
export function pipelineOrder(
  o: OrderFacts,
  terms: PipelineTerms
): PipelineOrder | null {
  const estimate = estimateOf(o);
  const receivedCents = sum(o.receipts.map((r) => r.amountCents));
  const invoicedCents = sum(
    o.receipts.filter((r) => r.invoiced).map((r) => r.amountCents)
  );
  const base = {
    claimId: o.claimId,
    claimant: o.claimant,
    caseRef: o.caseRef,
    orderedOn: o.orderedOn,
    fileFrom: o.fileFrom,
    group: o.group,
    estimate,
    staff: o.staff,
    receivedCents,
    invoicedCents,
  };
  if (!estimate)
    return { ...base, remainingRefundCents: null, remainingRevenueCents: null };
  const part = (r: { feeCents: Cents; atlaesCents: Cents }) =>
    terms.invoicedPart === 'fee' ? r.feeCents : r.atlaesCents;
  // A credit without a fee (the cap is used up) is never invoiced.
  const settledCents = sum(
    o.receipts
      .filter((r) => r.invoiced || part(r) === 0)
      .map((r) => r.amountCents)
  );
  const remainingRefundCents = estimate.totalCents - settledCents;
  if (remainingRefundCents <= 0) return null;

  // Arrived and not invoiced: the fees fixed with the credit.
  let gross = sum(o.receipts.filter((r) => !r.invoiced).map(part));
  const expected = estimate.totalCents - receivedCents;
  if (expected > 0) {
    const cfg = o.direct ? { ...terms.fee, lawFirmFeeEur: 0 } : terms.fee;
    const split = computeFeeSplit(expected / 100, cfg, {
      deregistrationSurchargeEur: deregistrationSurchargeFor(
        o.deregistration,
        cfg
      ),
      // The cap, the firm's share and the EUR 50 are used up case by case.
      prior: o.receipts.length
        ? {
            percentageFee:
              sum(o.receipts.map((r) => r.feeCents - r.surchargeCents)) / 100,
            lawFirmFee: sum(o.receipts.map((r) => r.firmCents)) / 100,
            deregistration: sum(o.receipts.map((r) => r.surchargeCents)) / 100,
          }
        : null,
    });
    gross += part({
      feeCents: toCents(split.fee),
      atlaesCents: toCents(split.atlaesShare),
    });
  }
  return {
    ...base,
    remainingRefundCents,
    remainingRevenueCents: netCents(gross, terms.taxRatePercent),
  };
}

export interface PipelineTotal {
  orders: number;
  withEstimate: number;
  withoutEstimate: number;
  refundCents: Cents;
  revenueCents: Cents;
}

export interface PipelineFigures {
  active: PipelineTotal;
  future: PipelineTotal;
  combined: PipelineTotal;
  /** Orders with an estimate, by where it comes from. */
  bases: { basis: EstimateBasis; orders: number; refundCents: Cents }[];
}

export function pipelineFigures(orders: PipelineOrder[]): PipelineFigures {
  const total = (rows: PipelineOrder[]): PipelineTotal => {
    const known = rows.filter((o) => o.estimate);
    return {
      orders: rows.length,
      withEstimate: known.length,
      withoutEstimate: rows.length - known.length,
      refundCents: sum(known.map((o) => o.remainingRefundCents ?? 0)),
      revenueCents: sum(known.map((o) => o.remainingRevenueCents ?? 0)),
    };
  };
  return {
    active: total(orders.filter((o) => o.group === 'active')),
    future: total(orders.filter((o) => o.group === 'future')),
    combined: total(orders),
    bases: ESTIMATE_BASES.map((basis) => {
      const rows = orders.filter((o) => o.estimate?.basis === basis);
      return {
        basis,
        orders: rows.length,
        refundCents: sum(rows.map((o) => o.remainingRefundCents ?? 0)),
      };
    }).filter((b) => b.orders),
  };
}
