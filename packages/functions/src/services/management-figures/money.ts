/** Sums in whole cents; the decimals of the database are never added up. */

export type Cents = number;

/** `1234.5` or `'1234.50'` → 123450. */
export const toCents = (v: string | number | null | undefined): Cents =>
  Math.round(Number(v ?? 0) * 100);

export const sum = (values: Cents[]): Cents =>
  values.reduce((a, b) => a + b, 0);

/** Gross to net, rounded to the cent like the invoice. */
export function netCents(gross: Cents, taxRatePercent: number): Cents {
  // Basis points: 19 % → 11900.
  const divisor = 10_000 + Math.round(taxRatePercent * 100);
  return Math.round((gross * 10_000) / divisor);
}
