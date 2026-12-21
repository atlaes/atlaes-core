// VERBATIM COPY of packages/functions/src/services/payout-flow/bank-validation.ts
// (the backend validates again). Keep both files identical below this line.
/**
 * Bank identifiers and countries: IBAN, BIC, CLABE, account numbers and
 * country names. The fields a payout method needs are in
 * release-methods.ts, the ones at intake in intake-profiles.ts. Pure: the
 * GPR app keeps a verbatim copy (apps/gpr/components/account/payout/).
 */

export type PayoutRoute = 'A' | 'B' | 'C';

/** What the Zahlungserklärung and the payout queue need. */
export interface NormalizedAccount {
  accountHolder: string;
  bank: string;
  country: string;
  currency: string;
  iban: string | null;
  bic: string | null;
  accountNumber: string | null;
  routingLabel: string | null;
  routingValue: string | null;
  taxId?: string | null;
  phone?: string | null;
  /** Release step v1.5: "Resident" / "Non-Resident". */
  accountType?: string | null;
  /** Of the beneficiary's address, where the currency needs it. */
  region?: string | null;
  postalCode?: string | null;
  /** SWIFT only: the bank's address, never the client's. */
  bankAddress?: BankAddress | null;
}

export interface BankAddress {
  street: string;
  city: string;
  postalCode: string | null;
  region: string | null;
}

// IBAN lengths per country (SWIFT IBAN registry).
export const IBAN_LENGTHS: Record<string, number> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

// SEPA scheme countries (EU/EEA + CH, GB, MC, SM, AD, VA, …).
export const SEPA_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'IS',
  'LI',
  'NO',
  'CH',
  'GB',
  'MC',
  'SM',
  'AD',
  'VA',
  'GI',
  'AL',
  'MD',
  'ME',
  'MK',
  'RS',
]);

export const compact = (v: string | null | undefined): string =>
  (v ?? '').replace(/[\s-]/g, '').toUpperCase();

export function isValidIban(raw: string | null | undefined): boolean {
  const iban = compact(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(iban)) return false;
  const len = IBAN_LENGTHS[iban.slice(0, 2)];
  if (!len || iban.length !== len) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

export function formatIban(raw: string | null | undefined): string {
  return compact(raw)
    .replace(/(.{4})/g, '$1 ')
    .trim();
}

export function isValidBic(raw: string | null | undefined): boolean {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(compact(raw));
}

/** US ABA routing number: 9 digits, weighted checksum 3-7-1. */
export function isValidAbaRouting(raw: string | null | undefined): boolean {
  const v = compact(raw);
  if (!/^\d{9}$/.test(v)) return false;
  const d = v.split('').map(Number);
  const sum =
    3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0 && v !== '000000000';
}

/** Mexico CLABE: 18 digits, weights 3-7-1, check digit (10 − sum mod 10) mod 10. */
export function isValidClabe(raw: string | null | undefined): boolean {
  const v = compact(raw);
  if (!/^\d{18}$/.test(v)) return false;
  const w = [3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (Number(v[i]) * w[i % 3]) % 10;
  return (10 - (sum % 10)) % 10 === Number(v[17]);
}

// Withdrawn codes Intl still names ("DD" → "Germany", "YU", …).
const DEPRECATED_REGIONS = new Set([
  'AN',
  'BU',
  'CS',
  'DD',
  'DY',
  'FQ',
  'FX',
  'HV',
  'NH',
  'NQ',
  'NT',
  'PC',
  'PU',
  'PZ',
  'RH',
  'SU',
  'TP',
  'UK',
  'VD',
  'WK',
  'YD',
  'YU',
  'ZR',
]);

interface RegionNames {
  of(code: string): string | undefined;
}

/** Intl.DisplayNames without needing the ES2020 lib typings. */
function regionNames(): RegionNames {
  const Ctor = (
    Intl as unknown as {
      DisplayNames?: new (l: string[], o: { type: string }) => RegionNames;
    }
  ).DisplayNames;
  if (!Ctor) throw new Error('Intl.DisplayNames unavailable');
  return new Ctor(['en'], { type: 'region' });
}

/** ISO2 for a country name or code ("Germany", "DE", "de" → "DE"). */
export function countryCode(
  nameOrCode: string | null | undefined
): string | null {
  const v = (nameOrCode ?? '').trim();
  if (!v) return null;
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  const target = v.toLowerCase();
  const aliases: Record<string, string> = {
    usa: 'US',
    'united states of america': 'US',
    uk: 'GB',
    'great britain': 'GB',
    england: 'GB',
    deutschland: 'DE',
  };
  if (aliases[target]) return aliases[target];
  try {
    const names = regionNames();
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        if (DEPRECATED_REGIONS.has(code)) continue;
        let name: string | undefined;
        try {
          name = names.of(code);
        } catch {
          continue;
        }
        if (name && name !== code && name.toLowerCase() === target) return code;
      }
    }
  } catch {
    // Intl.DisplayNames unavailable
  }
  return null;
}

export function countryName(code: string | null | undefined): string {
  if (!code) return '';
  try {
    return regionNames().of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}
