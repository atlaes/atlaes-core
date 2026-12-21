/**
 * Estimate for managed conversion (spec v1.5, screen 3). Pure, apart from
 * the reference rate that is passed in.
 *
 * The tier applies to the full euro amount available for payout; the cost
 * sits in the rate: client rate = reference rate × (1 − tier). Nothing is
 * rounded before the payout, which is rounded to the currency's minor unit.
 */

import type { PayoutQuote } from '../../drizzle/schema/payout';
import { round2 } from '../drv-pack/fee';
import { conversionCostRate, type ReferenceRate } from './providers';

/** Tiers and formula of spec v1.5. */
export const PRICING_VERSION = 'v1.5-2026-12-18';

/** An estimate must be refreshed after this time. */
export const QUOTE_VALID_HOURS = 24;

/**
 * The ECB publishes on bank working days; the longest gap (Easter,
 * Christmas) is five days. An older rate means the feed is broken.
 */
const MAX_RATE_AGE_DAYS = 6;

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

/** null when no usable reference rate exists: no estimate, no method. */
export function buildQuote(
  amountEur: number,
  currency: string,
  reference: ReferenceRate | null,
  now: Date = new Date()
): PayoutQuote | null {
  if (!reference || !(reference.rate > 0) || !(amountEur > 0)) return null;
  const age =
    (now.getTime() - Date.parse(`${reference.date}T00:00:00Z`)) / 86_400_000;
  if (!(age < MAX_RATE_AGE_DAYS + 1)) return null;
  const tier = conversionCostRate(amountEur);
  const clientRate = reference.rate * (1 - tier);
  const units = minorUnits(currency);
  return {
    source: 'ECB',
    rateDate: reference.date,
    currency,
    amountEur,
    referenceRate: reference.rate,
    clientRate,
    tier,
    costEur: round2(amountEur * tier),
    estimate: Number((amountEur * clientRate).toFixed(units)),
    quotedAt: now.toISOString(),
    expiresAt: new Date(
      now.getTime() + QUOTE_VALID_HOURS * 3_600_000
    ).toISOString(),
    pricingVersion: PRICING_VERSION,
  };
}

export function quoteExpired(q: PayoutQuote, now: Date = new Date()): boolean {
  return Date.parse(q.expiresAt) <= now.getTime();
}

/** The client has to look again: another payout, rate or cost. */
export function quoteDiffers(a: PayoutQuote, b: PayoutQuote): boolean {
  return (
    a.estimate !== b.estimate ||
    a.tier !== b.tier ||
    a.amountEur !== b.amountEur ||
    a.currency !== b.currency
  );
}
