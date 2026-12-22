/**
 * Payout provider facts (brief Part 2 §3 and §5; spec v1.5, screen 3).
 * Route A = SEPA in euros, B = conversion arranged by SummitFX and executed
 * by TransferMate, C = euros by SWIFT, converted by the receiving bank.
 *
 * Which methods a client is offered and the bank fields they need are in
 * release-methods.ts, the estimate in quote.ts. The collection account for
 * route B is set by ops in the admin (services/payout-accounts.ts, key
 * summitfx_collection).
 */

export type PayoutRouteCode = 'A' | 'B' | 'C';

export const CONVERSION_PROVIDER = 'SummitFX';

/**
 * Conversion cost rate on the full amount available for payout (EUR):
 * 1.5% below 15,000 · 1.0% from 15,000 through 25,000 · 0.7% above.
 */
export function conversionCostRate(amountEur: number): number {
  if (amountEur < 15000) return 0.015;
  if (amountEur <= 25000) return 0.01;
  return 0.007;
}

export interface ReferenceRate {
  /** Units of `currency` per 1 EUR (ECB convention). */
  rate: number;
  /** Rate date (YYYY-MM-DD). */
  date: string;
  /** When we fetched it (ISO), as opposed to the rate date. */
  retrievedAt?: string;
}
