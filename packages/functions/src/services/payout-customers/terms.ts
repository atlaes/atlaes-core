/**
 * The terms of a mandate from before the platform (launch handover ch. 08,
 * "First credit on an existing mandate"): checked against the original
 * agreement before the first credit is booked. Pure.
 */

import { z } from 'zod';
import type { MandateTerms } from '../../drizzle/schema/payout-customers';
import { blankBankDetails } from '../old-process/bank-details';
import { DEFAULT_FEE_CONFIG, round2, type FeeConfig } from '../drv-pack/fee';
import type { PriorFees } from '../payout-flow/additional-award';

export const TERMS_CHECK_REQUIRED = 'terms_check_required';
export const TERMS_CHECK_TEXT =
  'Check the terms of this mandate before its first payment is booked. The payment waits under Funds received → Needs attention.';
export const TERMS_LOCKED = 'terms_locked';
export const TERMS_LOCKED_TEXT =
  'The terms of this case are fixed: a payment is booked already, or it is an ordinary case. Assign the payment without a terms check.';

/** Typed by staff and kept for good: an account number in it is blanked. */
export const staffText = (max: number) =>
  z
    .string()
    .trim()
    .min(3, 'Enter at least three characters')
    .max(max)
    .transform(blankBankDetails);
const text = staffText;

export const termsSchema = z
  .object({
    /** Percent including VAT, e.g. 9.75. */
    ratePercent: z.number().min(0).max(30),
    capEur: z.number().min(0).max(25000),
    /** Where the agreement is and what it says; null: none was found. */
    agreement: text(1000).nullable(),
    minimumFee: z.boolean().default(false),
    /** null: staff checked that nothing was charged before. */
    prior: z
      .object({
        feeEur: z.number().positive().max(25000),
        deregistration: z.boolean(),
        note: text(1000),
      })
      .nullable(),
    /** What shows the agreed and unpaid EUR 50 service; null: none. */
    deregistration: text(1000).nullable(),
    exceptionReason: text(1000).nullable().default(null),
    /** "I checked these terms against the original agreement." */
    verified: z.literal(true, {
      errorMap: () => ({ message: 'Confirm that you checked the terms' }),
    }),
  })
  .strict();
export type TermsInput = z.input<typeof termsSchema>;

export function mandateTermsOf(t: z.output<typeof termsSchema>): MandateTerms {
  return {
    rate: Math.round(t.ratePercent * 100) / 10_000,
    capEur: round2(t.capEur),
    agreement: t.agreement,
    minimumFee: t.minimumFee,
    prior: t.prior && { ...t.prior, feeEur: round2(t.prior.feeEur) },
    deregistration: t.deregistration,
    exceptionReason: t.exceptionReason,
  };
}

/** What only a manager may decide, in words; empty: standard terms. */
export function termsExceptions(
  t: MandateTerms,
  standard: FeeConfig = DEFAULT_FEE_CONFIG
): string[] {
  const out: string[] = [];
  if (!t.agreement) out.push('no agreement was found');
  if (t.minimumFee) out.push('the agreement names a minimum fee');
  if (Math.abs(t.rate - standard.rate) > 1e-9)
    out.push(`the rate is not ${round2(standard.rate * 100)}%`);
  if (round2(t.capEur) !== round2(standard.capEur))
    out.push(`the cap is not EUR ${standard.capEur.toFixed(2)}`);
  return out;
}

/** A combination that cannot be right, else null. */
export function termsConflict(t: MandateTerms): string | null {
  if (t.prior && t.prior.feeEur > t.capEur)
    return 'The fees already charged are above the cap. Check both figures.';
  if (t.prior?.deregistration && t.deregistration)
    return 'The EUR 50 service is marked as already charged and as still to charge. Choose one.';
  return null;
}

/** What the booking needs of the terms. */
export interface BookingTerms {
  config: { rate: number; capEur: number };
  /** Charge the EUR 50 with this payment. */
  deregistration: boolean;
  /** Charged before the platform. */
  prior: PriorFees | null;
}

export function bookingTerms(
  t: MandateTerms,
  standard: FeeConfig
): BookingTerms {
  return {
    config: { rate: t.rate, capEur: t.capEur },
    deregistration: !!t.deregistration,
    // The earlier payout has settled the law firm's share either way: kept
    // back from it or, when it was small, in the annual settlement.
    prior: t.prior && {
      percentageFee: t.prior.feeEur,
      lawFirmFee:
        t.prior.feeEur > standard.lawFirmFeeEur ? standard.lawFirmFeeEur : 0,
      deregistration: t.prior.deregistration
        ? (standard.deregistrationSurchargeEur ?? 0)
        : 0,
    },
  };
}

export function addPrior(
  a: PriorFees | null,
  b: PriorFees | null
): PriorFees | null {
  if (!a || !b) return a ?? b;
  return {
    percentageFee: round2(a.percentageFee + b.percentageFee),
    lawFirmFee: round2(a.lawFirmFee + b.lawFirmFee),
    deregistration: round2(a.deregistration + b.deregistration),
  };
}

/** The terms handed to the booking, with the row that records them. */
export interface TermsForBooking {
  booking: BookingTerms;
  save: (tx: any, releaseId: string) => Promise<void>;
}
