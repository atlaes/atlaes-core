/**
 * The pricing terms of the managed service, for structured data and checks.
 * They are contract terms, not reporting figures: a quarterly release of
 * `tokens.json` never changes them.
 */
export const PRICING_TERMS = {
  /** Success fee as a share of the gross refund. */
  rate: '9.75%',
  /** Highest fee, including VAT. */
  cap: '€2,500',
} as const;
