/**
 * Managed conversion (spec v1.5, screen 3, with the addendum of 21 Dec
 * 2026): the agreed cost, and an illustration of the payout where a current
 * reference rate exists. Pure, apart from the rate that is passed in.
 *
 * The client agrees to the cost: a percentage of the full euro amount, which
 * sits in the rate (client rate = reference rate × (1 − tier)). The rate and
 * the estimate only illustrate it. They never decide whether the method is
 * offered or can be signed, and they do not expire.
 */

import type { PayoutQuote } from '../../drizzle/schema/payout';
import { round2 } from '../drv-pack/fee';
import { rateIsCurrent } from './ecb';
import { conversionCostRate, type ReferenceRate } from './providers';

/** Tiers and formula of spec v1.5. */
export const PRICING_VERSION = 'v1.5-2026-12-18';

export function minorUnits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', {
        style: 'currency',
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/**
 * null only when the cost itself is unknown. Without a current reference
 * rate the illustration fields are null, never zero.
 */
export function buildQuote(
  amountEur: number,
  currency: string,
  reference: ReferenceRate | null,
  now: Date = new Date()
): PayoutQuote | null {
  if (!(amountEur > 0) || !currency) return null;
  const tier = conversionCostRate(amountEur);
  const usable =
    !!reference &&
    reference.rate > 0 &&
    Number.isFinite(reference.rate) &&
    rateIsCurrent(reference.date, now);
  const clientRate = usable ? reference.rate * (1 - tier) : null;
  return {
    currency,
    amountEur,
    tier,
    costEur: round2(amountEur * tier),
    source: usable ? 'ECB' : null,
    rateDate: usable ? reference.date : null,
    retrievedAt: usable ? (reference.retrievedAt ?? null) : null,
    referenceRate: usable ? reference.rate : null,
    clientRate,
    estimate:
      clientRate === null
        ? null
        : Number((amountEur * clientRate).toFixed(minorUnits(currency))),
    quotedAt: now.toISOString(),
    pricingVersion: PRICING_VERSION,
  };
}

/** What the client agreed to is different: review and sign again. */
export function termsDiffer(a: PayoutQuote, b: PayoutQuote): boolean {
  return (
    a.tier !== b.tier ||
    a.costEur !== b.costEur ||
    a.amountEur !== b.amountEur ||
    a.currency !== b.currency
  );
}

/** Another rate day, or an estimate where there was none (or none now). */
export function illustrationDiffers(a: PayoutQuote, b: PayoutQuote): boolean {
  return (
    a.estimate !== b.estimate ||
    a.referenceRate !== b.referenceRate ||
    a.rateDate !== b.rateDate
  );
}
