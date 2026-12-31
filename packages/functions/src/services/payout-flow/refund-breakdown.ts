/**
 * Screen 2 "Your refund" (refund decision & payout release v1.5, 18 Dec
 * 2026; Figma G04 / G04b).
 *
 * The figures are the ones frozen on the release when the funds were
 * recorded, not a new calculation: the client sees what the invoice and
 * the payment instruction carry. `figureProblems` holds a release whose
 * figures do not add up, or differ from the issued invoice or from the
 * fee rules the payment instruction applies; staff resolve it before the
 * client sees any amount.
 */

import {
  computeFeeSplit,
  DEFAULT_FEE_CONFIG,
  round2,
  type FeeConfig,
} from '../drv-pack/fee';

import type { PriorFees } from './additional-award';

export const SMALL_REFUND_FLAG = 'small refund – annual settlement';

const EUR = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** €29,601.90 */
export function eur(n: number): string {
  return `€${EUR.format(n)}`;
}

/** 0.0975 → "9.75%" */
export function percent(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

/** The split stored on a release (EUR, two decimals). */
export interface ReleaseFigures {
  amountReceived: number;
  /** Service fee + deregistration service. */
  fee: number;
  deregistration: number;
  lawFirmFee: number;
  atlaesShare: number;
  clientAmount: number;
  capped: boolean;
  smallRefund: boolean;
  /** Paid out after an earlier release of the same case. */
  additional?: boolean;
  /** Fees charged by then; an additional refund without them is held. */
  prior?: PriorFees | null;
  /** Missing after a transfer came back (due.ts). */
  notReturned?: number;
}

export type BreakdownRowKind =
  | 'refund'
  | 'fee'
  | 'deregistration'
  | 'not_returned'
  | 'total';

/** Also shown by the client's payout page. */
export const NOT_RETURNED_LABEL =
  'Did not come back with your returned transfer (for example bank charges)';

export interface BreakdownRow {
  kind: BreakdownRowKind;
  label: string;
  amount: string; // formatted, incl. "− " for deductions
  value: number;
}

export interface RefundBreakdown {
  rows: BreakdownRow[];
  /**
   * Who receives the service fee; null for a small refund, where the
   * whole fee goes to ATLAES and no split is shown, and for an additional
   * refund when the law firm already had its share.
   */
  allocation: { serviceFee: string; lawFirm: string; atlaes: string } | null;
}

/** Service fee without the separately charged deregistration service. */
const serviceFee = (f: ReleaseFigures) => round2(f.fee - f.deregistration);

export function buildRefundBreakdown(
  f: ReleaseFigures,
  cfg: FeeConfig = DEFAULT_FEE_CONFIG
): RefundBreakdown {
  const fee = serviceFee(f);
  const rows: BreakdownRow[] = [
    {
      kind: 'refund',
      label: f.additional
        ? 'Additional refund amount'
        : 'Approved refund amount',
      amount: eur(f.amountReceived),
      value: f.amountReceived,
    },
    {
      kind: 'fee',
      label:
        f.capped && fee === 0
          ? 'Service fee (maximum already paid)'
          : f.capped
            ? 'Service fee (capped, including VAT)'
            : `Service fee (${percent(cfg.rate)}, including VAT)`,
      amount: fee === 0 ? eur(0) : `− ${eur(fee)}`,
      value: fee,
    },
  ];
  if (f.deregistration > 0)
    rows.push({
      kind: 'deregistration',
      label: 'German deregistration service (including VAT)',
      amount: `− ${eur(f.deregistration)}`,
      value: f.deregistration,
    });
  const notReturned = f.notReturned ?? 0;
  if (notReturned > 0)
    rows.push({
      kind: 'not_returned',
      label: NOT_RETURNED_LABEL,
      amount: `− ${eur(notReturned)}`,
      value: notReturned,
    });
  const total = round2(f.clientAmount - notReturned);
  rows.push({
    kind: 'total',
    label: 'Amount available for payout',
    amount: eur(total),
    value: total,
  });
  return {
    rows,
    allocation:
      f.smallRefund || f.lawFirmFee === 0
        ? null
        : {
            serviceFee: eur(fee),
            lawFirm: eur(f.lawFirmFee),
            atlaes: eur(round2(f.atlaesShare - f.deregistration)),
          },
  };
}

/**
 * Reasons to hold the figures for staff; empty when they are sound.
 * `invoice`: the issued ATLAES invoice of the release, with the amount the
 * release says it should carry.
 */
export function figureProblems(
  f: ReleaseFigures,
  cfg: FeeConfig = DEFAULT_FEE_CONFIG,
  invoice: { gross: number; expected: number } | null = null
): string[] {
  const out: string[] = [];
  const same = (a: number, b: number) => round2(a) === round2(b);
  if (Object.values(f).some((v) => typeof v === 'number' && !(v >= 0)))
    out.push('An amount is missing or below zero.');
  if (!same(f.amountReceived - f.fee, f.clientAmount))
    out.push(
      `Refund ${eur(f.amountReceived)} less fees ${eur(f.fee)} is not the payout amount ${eur(f.clientAmount)}.`
    );
  if (!same(f.lawFirmFee + f.atlaesShare, f.fee))
    out.push(
      `Law firm ${eur(f.lawFirmFee)} and ATLAES ${eur(f.atlaesShare)} do not add up to the fees of ${eur(f.fee)}.`
    );
  // The payment instruction works the split out again from the same rules.
  if (f.additional && !f.prior)
    out.push(
      'This additional refund was recorded without the fees already paid. Cancel the release and record the funds again.'
    );
  // Recorded before 30 Dec 2026: kept on every payout after a small one.
  else if (f.prior && f.lawFirmFee > 0)
    out.push(
      `The law firm's ${eur(f.lawFirmFee)} is kept back a second time: the first payout of this case has settled it. Cancel the release and record the funds again. If they came from a bank statement, the credit is then back under Funds received, and a manager has to assign it to this case again, with a reason. The amount for the client stays the same.`
    );
  else if (f.amountReceived > 0) {
    const now = computeFeeSplit(f.amountReceived, cfg, {
      deregistrationSurchargeEur: f.deregistration,
      prior: f.prior,
    });
    if (
      !same(now.fee, f.fee) ||
      !same(now.lawFirmFee, f.lawFirmFee) ||
      !same(now.clientAmount, f.clientAmount) ||
      now.capped !== f.capped ||
      // Further payouts recorded before 30 Dec 2026 may still say small; it
      // changes no amount, and the annual settlement counts a case once.
      (!f.prior && now.smallRefund !== f.smallRefund)
    )
      out.push(
        `The stored fees of ${eur(f.fee)} differ from the current fee rules (${eur(now.fee)}).`
      );
  }
  if (invoice && !same(invoice.gross, invoice.expected))
    out.push(
      `The invoice is for ${eur(invoice.gross)}, the release has ${eur(invoice.expected)}.`
    );
  return out;
}
