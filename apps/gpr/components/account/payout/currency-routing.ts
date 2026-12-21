// VERBATIM COPY of packages/functions/src/services/payout-flow/currency-routing.ts
// (used by release-methods.ts). Keep both files identical below this line.
/**
 * Payout currency codes (owner files of 30 Oct 2026). Informal codes are
 * normalised first (NTD → TWD, RMB → CNY, YEN → JPY). Which currencies can
 * be paid out is in intake-profiles.ts and release-methods.ts.
 */

export const CURRENCY_ALIASES: Record<string, string> = {
  NTD: 'TWD',
  RMB: 'CNY',
  YEN: 'JPY',
};

/** Mandatory beneficiary tax ID (BRL: CPF, BDT: 12-digit tax ID). */
export const TAX_ID_REQUIRED: readonly string[] = ['BDT', 'BRL'];
/** Mandatory beneficiary phone number. */
export const PHONE_REQUIRED: readonly string[] = ['BDT', 'BRL', 'KRW'];

/** ISO 4217 code after alias normalisation (trimmed, upper case). */
export function normaliseCurrency(value: string | null | undefined): string {
  const c = (value ?? '').trim().toUpperCase();
  return CURRENCY_ALIASES[c] ?? c;
}
