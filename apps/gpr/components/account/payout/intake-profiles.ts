// VERBATIM COPY of packages/functions/src/services/payout-flow/intake-profiles.ts
// (the claim form's payout step). Keep both files identical below this line.
/**
 * Intake payout step (claim form) — Johannes, Slack 16 Dec 2026,
 * "GPR-Payout-Fields-v2" (Slack file F0CT06K4ZCN, v2.0 of 2026-12-16).
 *
 * The client gives bank country, currency, account holder and bank name,
 * plus the local details the currency's field profile lists for that bank
 * country (AUD: BSB + account number, INR: IFSC + account number + account
 * type, ZAR: account number, …). SWIFT/BIC, tax ID and phone wait for the
 * escrow release, where the payout method is chosen and signed. The first
 * matching branch decides what is shown:
 *
 *  restricted_review  bank country under a GPR hold (RU, BY, SD, IR, KP),
 *                     or no route at all: no form, the client can use
 *                     another account or add details later
 *  eur                EUR asked for: own SEPA account (IBAN) or, outside
 *                     SEPA, direct EUR SWIFT (bank name, SWIFT/BIC and IBAN
 *                     or account number) where Wise reaches the country
 *  mapped             listed currency with a profile for this bank country
 *  unmapped           listed currency, no profile (or a disabled one): keep
 *                     the currency, IBAN or account number if known
 *  unsupported        currency we can't pay out (PHP, QAR, …): propose EUR
 *                     at once, keep the requested currency stored
 *
 * Pure. The GPR app keeps a verbatim copy at
 * apps/gpr/components/account/payout/intake-profiles.ts (checked by
 * intake-profiles.test.ts). The profile data below is generated from the
 * JSON; regenerate rather than hand-edit when Johannes sends a new version.
 */

import {
  IBAN_LENGTHS,
  SEPA_COUNTRIES,
  compact,
  isValidBic,
  isValidClabe,
  isValidIban,
} from './bank-validation';

export interface FieldRule {
  label: string;
  format: string;
  pattern: RegExp;
  kind?: 'local' | 'iban' | 'clabe';
}

export interface IntakeProfile {
  bankCountry: string;
  show: Array<'account' | 'routing' | 'accountType'>;
  account: FieldRule;
  routing?: FieldRule;
  /** Release accepts SWIFT/BIC instead (MXN, SGD): optional at intake. */
  routingOptional?: boolean;
  /** Provider has not confirmed a method: treat as unmapped. */
  disabled?: boolean;
}

// ---- Generated from GPR-Payout-Fields-v2.json (do not edit by hand) ----

export const INTAKE_PROFILES: Record<string, IntakeProfile> = {
  AED: {
    bankCountry: 'AE',
    show: ['account'],
    account: {
      label: 'IBAN',
      format:
        '23 characters starting with AE. Check national structure and MOD 97.',
      pattern: /^AE[0-9]{2}[A-Z0-9]{19}$/,
      kind: 'iban',
    },
  },
  AUD: {
    bankCountry: 'AU',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: 'Up to 9 digits',
      pattern: /^[0-9]{1,9}$/,
      kind: 'local',
    },
    routing: {
      label: 'BSB',
      format: '6 digits. Bank (3) + branch (3). Accept XXX-XXX.',
      pattern: /^[0-9]{6}$/,
    },
  },
  BDT: {
    bankCountry: 'BD',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '7–17 digits',
      pattern: /^[0-9]{7,17}$/,
      kind: 'local',
    },
    routing: {
      label: 'BEFTN routing number',
      format: '9 digits. Confirm the active channel for this payout.',
      pattern: /^[0-9]{9}$/,
    },
  },
  BRL: {
    bankCountry: 'BR',
    show: ['account'],
    account: {
      label: 'IBAN',
      format:
        '29 characters starting with BR. Check national structure and MOD 97.',
      pattern: /^BR[0-9]{2}[A-Z0-9]{25}$/,
      kind: 'iban',
    },
  },
  CAD: {
    bankCountry: 'CA',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '7–12 digits',
      pattern: /^[0-9]{7,12}$/,
      kind: 'local',
    },
    routing: {
      label: 'Canadian routing number',
      format:
        '8 or 9 digits. If split, collect institution (3) and transit (5). Confirm order and leading zero for export.',
      pattern: /^[0-9]{8,9}$/,
    },
  },
  CHF: {
    bankCountry: 'CH',
    show: ['account'],
    account: {
      label: 'IBAN',
      format:
        '21 characters starting with CH. Check national structure and MOD 97.',
      pattern: /^CH[0-9]{2}[A-Z0-9]{17}$/,
      kind: 'iban',
    },
  },
  CNY: {
    bankCountry: 'CN',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '6–37 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{6,37}$/,
      kind: 'local',
    },
  },
  EGP: {
    bankCountry: 'EG',
    show: ['account'],
    account: {
      label: 'IBAN',
      format:
        '29 characters starting with EG. Check national structure and MOD 97.',
      pattern: /^EG[0-9]{2}[A-Z0-9]{25}$/,
      kind: 'iban',
    },
  },
  GBP: {
    bankCountry: 'GB',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '8 digits',
      pattern: /^[0-9]{8}$/,
      kind: 'local',
    },
    routing: {
      label: 'Sort code',
      format: '6 digits. Accept XX-XX-XX.',
      pattern: /^[0-9]{6}$/,
    },
  },
  GHS: {
    bankCountry: 'GH',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '10–16 digits',
      pattern: /^[0-9]{10,16}$/,
      kind: 'local',
    },
    disabled: true,
  },
  IDR: {
    bankCountry: 'ID',
    show: ['account', 'routing', 'accountType'],
    account: {
      label: 'Account number',
      format: '9–20 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{9,20}$/,
      kind: 'local',
    },
    routing: {
      label: 'Bank and branch code',
      format: '7 digits. Bank (3) + branch (4).',
      pattern: /^[0-9]{7}$/,
    },
  },
  INR: {
    bankCountry: 'IN',
    show: ['account', 'routing', 'accountType'],
    account: {
      label: 'Account number',
      format: '4–20 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{4,20}$/,
      kind: 'local',
    },
    routing: {
      label: 'IFSC',
      format: '11 characters. Four letters, zero, then six letters or digits.',
      pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/,
    },
  },
  JPY: {
    bankCountry: 'JP',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '5–19 digits',
      pattern: /^[0-9]{5,19}$/,
      kind: 'local',
    },
  },
  KES: {
    bankCountry: 'KE',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '6–16 digits',
      pattern: /^[0-9]{6,16}$/,
      kind: 'local',
    },
  },
  KRW: {
    bankCountry: 'KR',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '8–16 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{8,16}$/,
      kind: 'local',
    },
  },
  MXN: {
    bankCountry: 'MX',
    show: ['account', 'routing'],
    account: {
      label: 'CLABE',
      format: '18 digits',
      pattern: /^[0-9]{18}$/,
      kind: 'clabe',
    },
    routing: {
      label: 'National bank code',
      format:
        '3–6 digits. Do not infer from CLABE without provider confirmation.',
      pattern: /^[0-9]{3,6}$/,
    },
    routingOptional: true,
  },
  NZD: {
    bankCountry: 'NZ',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '10 or 16 alphanumeric characters',
      pattern: /^(?:[A-Za-z0-9]{10}|[A-Za-z0-9]{16})$/,
      kind: 'local',
    },
    routing: {
      label: 'Bank and branch code',
      format: '6 digits. Bank (2) + branch (4).',
      pattern: /^[0-9]{6}$/,
    },
  },
  SAR: {
    bankCountry: 'SA',
    show: ['account'],
    account: {
      label: 'IBAN',
      format:
        '24 characters starting with SA. Check national structure and MOD 97.',
      pattern: /^SA[0-9]{2}[A-Z0-9]{20}$/,
      kind: 'iban',
    },
  },
  SGD: {
    bankCountry: 'SG',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '6–21 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{6,21}$/,
      kind: 'local',
    },
    routing: {
      label: 'Bank and branch code',
      format: '7 digits. Bank (4) + branch (3).',
      pattern: /^[0-9]{7}$/,
    },
    routingOptional: true,
  },
  THB: {
    bankCountry: 'TH',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '8–15 digits',
      pattern: /^[0-9]{8,15}$/,
      kind: 'local',
    },
  },
  USD: {
    bankCountry: 'US',
    show: ['account', 'routing'],
    account: {
      label: 'Account number',
      format: '1–17 alphanumeric characters',
      pattern: /^[A-Za-z0-9]{1,17}$/,
      kind: 'local',
    },
    routing: {
      label: 'ACH routing number',
      format: '9 digits. Use the ACH number.',
      pattern: /^[0-9]{9}$/,
    },
  },
  ZAR: {
    bankCountry: 'ZA',
    show: ['account'],
    account: {
      label: 'Account number',
      format: '9–17 digits',
      pattern: /^[0-9]{9,17}$/,
      kind: 'local',
    },
  },
};

/** Currencies GPR can pay out (coverage.summitfx_currencies, EUR included). */
export const PAYOUT_CURRENCIES: readonly string[] = [
  'AED',
  'AMD',
  'AOA',
  'ARS',
  'AUD',
  'BBD',
  'BDT',
  'BHD',
  'BIF',
  'BND',
  'BOB',
  'BRL',
  'BWP',
  'BZD',
  'CAD',
  'CHF',
  'CLP',
  'CNY',
  'COP',
  'CRC',
  'CZK',
  'DKK',
  'DOP',
  'EGP',
  'ETB',
  'FJD',
  'GBP',
  'GEL',
  'GHS',
  'GTQ',
  'GYD',
  'HKD',
  'HNL',
  'HUF',
  'IDR',
  'ILS',
  'INR',
  'ISK',
  'JMD',
  'JOD',
  'JPY',
  'KES',
  'KHR',
  'KRW',
  'KWD',
  'KZT',
  'LKR',
  'LSL',
  'MAD',
  'MGA',
  'MKD',
  'MUR',
  'MXN',
  'MYR',
  'MZN',
  'NAD',
  'NGN',
  'NOK',
  'NPR',
  'NZD',
  'OMR',
  'PEN',
  'PKR',
  'PLN',
  'PYG',
  'RON',
  'RSD',
  'RWF',
  'SAR',
  'SEK',
  'SGD',
  'SLE',
  'SZL',
  'THB',
  'TND',
  'TRY',
  'TTD',
  'TWD',
  'TZS',
  'UAH',
  'UGX',
  'USD',
  'UYU',
  'VND',
  'XAF',
  'XCD',
  'XOF',
  'ZAR',
  'ZMW',
  'EUR',
];

/** No Wise transfer to or from these countries (provider_checks.wise). */
export const WISE_EXCLUDED_COUNTRIES: readonly string[] = [
  'AF',
  'BI',
  'BY',
  'CD',
  'CF',
  'CG',
  'CU',
  'ER',
  'IQ',
  'IR',
  'KP',
  'LY',
  'MM',
  'RU',
  'SD',
  'SO',
  'SS',
  'SY',
  'TD',
  'VE',
  'YE',
];

/** Non-SEPA bank countries Wise can send EUR to by SWIFT (public list). */
export const WISE_EUR_SWIFT_COUNTRIES: readonly string[] = [
  'AD',
  'AE',
  'AG',
  'AI',
  'AM',
  'AO',
  'AR',
  'AS',
  'AU',
  'AW',
  'AX',
  'AZ',
  'BA',
  'BB',
  'BD',
  'BF',
  'BG',
  'BH',
  'BJ',
  'BM',
  'BN',
  'BO',
  'BS',
  'BT',
  'BW',
  'CA',
  'CC',
  'CI',
  'CK',
  'CL',
  'CN',
  'CR',
  'CV',
  'CX',
  'DM',
  'DO',
  'DZ',
  'EC',
  'EG',
  'ES',
  'ET',
  'FJ',
  'FK',
  'FM',
  'FO',
  'GA',
  'GB',
  'GE',
  'GH',
  'GL',
  'GM',
  'GN',
  'GP',
  'GT',
  'GU',
  'GW',
  'GY',
  'HK',
  'HM',
  'HN',
  'HT',
  'ID',
  'IL',
  'IN',
  'JM',
  'JP',
  'KE',
  'KG',
  'KI',
  'KN',
  'KR',
  'KW',
  'KY',
  'KZ',
  'LA',
  'LB',
  'LC',
  'LK',
  'LR',
  'LS',
  'MA',
  'MH',
  'ML',
  'MN',
  'MO',
  'MP',
  'MR',
  'MS',
  'MU',
  'MV',
  'MW',
  'MX',
  'MY',
  'MZ',
  'NA',
  'NC',
  'NE',
  'NF',
  'NI',
  'NP',
  'NR',
  'NU',
  'NZ',
  'OM',
  'PA',
  'PE',
  'PF',
  'PG',
  'PH',
  'PR',
  'PW',
  'PY',
  'QA',
  'RS',
  'RW',
  'SA',
  'SB',
  'SC',
  'SG',
  'SH',
  'SJ',
  'SL',
  'SM',
  'SN',
  'SR',
  'ST',
  'SV',
  'TC',
  'TH',
  'TJ',
  'TL',
  'TN',
  'TO',
  'TR',
  'TT',
  'TV',
  'TW',
  'TZ',
  'UA',
  'UG',
  'UM',
  'US',
  'UY',
  'UZ',
  'VA',
  'VC',
  'VG',
  'VI',
  'VN',
  'VU',
  'WF',
  'WS',
  'YT',
  'ZA',
  'ZM',
];

/** GPR holds: no automatic payout form, review instead (gpr_recommended_settings.basis). */
export const PAYOUT_REVIEW_COUNTRIES: readonly string[] = [
  'BY',
  'IR',
  'KP',
  'RU',
  'SD',
];

export const INTAKE_COPY = {
  title: 'Can your account receive euros?',
  body: 'We can’t send your refund in {currency}, so we’ve selected euros (EUR). Please check with your bank that this account can receive euros from Germany, then enter the details below.',
  actions: ['Use another account', 'I’ll add my bank details later'],
  review:
    'Transfers to this account may be restricted. You can continue your application now and add your bank details later.',
  missingProfile:
    'You can save your account details now. We’ll ask for any additional details before payout.',
  eurDirect:
    'Please check with your bank that this account can receive euros from Germany.',
  unconfirmedPair:
    'We can’t send {currency} to this account, so we’ve selected euros (EUR). Please check with your bank that this account can receive euros from Germany, then enter the details below.',
  reviewTitle: 'We need to check your payout options',
  unavailableTitle: 'Please choose another account',
  unavailable:
    'We can’t transfer your refund to this account. You can use another account in your name or add your bank details later.',
} as const;

export const ACCOUNT_TYPE_OPTIONS: readonly string[] = [
  'Resident',
  'Non-Resident',
];

// ---- End of generated data ----

export type IntakeBranch =
  | 'incomplete'
  | 'restricted_review'
  | 'eur'
  | 'mapped'
  | 'unmapped'
  | 'unsupported';

export type IntakeFieldKey =
  | 'account'
  | 'routing'
  | 'accountType'
  | 'iban'
  | 'swiftBic'
  | 'identifier';

export interface IntakeField {
  key: IntakeFieldKey;
  label: string;
  required: boolean;
  /** Shown under the field. */
  hint?: string;
  options?: readonly string[];
}

export interface IntakePlan {
  branch: IntakeBranch;
  /** The client's own choice, kept even when EUR is proposed. */
  requestedCurrency: string;
  /** What we would transfer: EUR on the fallback, else the request. */
  transferCurrency: string | null;
  eurMethod: 'own_sepa' | 'direct_eur_swift' | null;
  /** Account fields on top of country, currency, holder and bank name. */
  fields: IntakeField[];
  notice: { title?: string; body: string } | null;
  /** False on restricted_review: only "another account" or "later". */
  canSave: boolean;
}

const CODE = /^[A-Z]{2}$/;
const has = (list: readonly string[], v: string) => list.indexOf(v) >= 0;

export function normaliseIntakeCurrency(v: string | null | undefined): string {
  return (v ?? '').trim().toUpperCase();
}

/** Can EUR reach an account in this country (own SEPA or Wise EUR SWIFT)? */
export function eurRouteFor(
  bankCountry: string
): 'own_sepa' | 'direct_eur_swift' | null {
  const c = bankCountry.toUpperCase();
  if (SEPA_COUNTRIES.has(c)) return 'own_sepa';
  if (has(WISE_EXCLUDED_COUNTRIES, c)) return null;
  return has(WISE_EUR_SWIFT_COUNTRIES, c) ? 'direct_eur_swift' : null;
}

/** The profile that applies to this currency and bank country, if any. */
export function intakeProfileFor(
  currency: string,
  bankCountry: string
): IntakeProfile | null {
  const p = INTAKE_PROFILES[normaliseIntakeCurrency(currency)];
  if (!p || p.disabled) return null;
  return p.bankCountry === bankCountry.toUpperCase() ? p : null;
}

/** "IBAN" where the bank country uses one, otherwise "Account number". */
function identifierLabel(bankCountry: string): string {
  return IBAN_LENGTHS[bankCountry.toUpperCase()] ? 'IBAN' : 'Account number';
}

function eurFields(method: 'own_sepa' | 'direct_eur_swift', country: string) {
  if (method === 'own_sepa')
    return [{ key: 'iban', label: 'IBAN', required: true }] as IntakeField[];
  return [
    { key: 'swiftBic', label: 'SWIFT/BIC', required: true },
    { key: 'identifier', label: identifierLabel(country), required: true },
  ] as IntakeField[];
}

/** What the payout step shows for a bank country and requested currency. */
export function intakePlan(
  bankCountryRaw: string | null | undefined,
  currencyRaw: string | null | undefined
): IntakePlan {
  const bankCountry = (bankCountryRaw ?? '').trim().toUpperCase();
  const currency = normaliseIntakeCurrency(currencyRaw);
  const base = {
    requestedCurrency: currency,
    transferCurrency: null,
    eurMethod: null,
    fields: [],
    notice: null,
    canSave: true,
  };
  if (!CODE.test(bankCountry) || !/^[A-Z]{3}$/.test(currency))
    return { ...base, branch: 'incomplete', canSave: false };

  const review: IntakePlan = {
    ...base,
    branch: 'restricted_review',
    canSave: false,
    notice: { title: INTAKE_COPY.reviewTitle, body: INTAKE_COPY.review },
  };
  // Destination restrictions first: they override the EUR fallback.
  if (has(PAYOUT_REVIEW_COUNTRIES, bankCountry)) return review;

  const eur = eurRouteFor(bankCountry);
  if (currency === 'EUR') {
    if (!eur) return review;
    return {
      ...base,
      branch: 'eur',
      transferCurrency: 'EUR',
      eurMethod: eur,
      fields: eurFields(eur, bankCountry),
      notice:
        eur === 'direct_eur_swift' ? { body: INTAKE_COPY.eurDirect } : null,
    };
  }

  if (has(PAYOUT_CURRENCIES, currency)) {
    const p = intakeProfileFor(currency, bankCountry);
    if (!p) {
      return {
        ...base,
        branch: 'unmapped',
        transferCurrency: currency,
        fields: [
          {
            key: 'identifier',
            label: `${identifierLabel(bankCountry)} (if you have it)`,
            required: false,
          },
        ],
        notice: { body: INTAKE_COPY.missingProfile },
      };
    }
    const fields: IntakeField[] = [];
    for (const key of p.show) {
      if (key === 'account')
        fields.push({
          key: 'account',
          label: p.account.label,
          required: true,
          hint: p.account.format,
        });
      else if (key === 'routing' && p.routing)
        fields.push({
          key: 'routing',
          label: p.routing.label,
          required: !p.routingOptional,
          hint: p.routing.format,
        });
      else if (key === 'accountType')
        fields.push({
          key: 'accountType',
          label: 'Account type',
          required: true,
          options: ACCOUNT_TYPE_OPTIONS,
          hint: 'Ask your bank how it classifies the account.',
        });
    }
    return { ...base, branch: 'mapped', transferCurrency: currency, fields };
  }

  // A currency we can't pay out: propose EUR straight away.
  if (!eur) return review;
  return {
    ...base,
    branch: 'unsupported',
    transferCurrency: 'EUR',
    eurMethod: eur,
    fields: eurFields(eur, bankCountry),
    notice: {
      title: INTAKE_COPY.title,
      body: INTAKE_COPY.body.replace('{currency}', currency),
    },
  };
}

export interface IntakeBankInput {
  bankCountry: string;
  currency: string;
  accountHolderName: string;
  bankName: string;
  account?: string | null;
  routing?: string | null;
  accountType?: string | null;
  iban?: string | null;
  swiftBic?: string | null;
  /** IBAN or account number (direct EUR SWIFT, unmapped). */
  identifier?: string | null;
}

/** The claim columns the step writes (all strings; '' clears a column). */
export interface IntakeBankRecord {
  bankCountry: string;
  requestedCurrency: string;
  preferredCurrency: string;
  accountHolderName: string;
  bankName: string;
  iban: string;
  accountNumber: string;
  bankRoutingCode: string;
  bsb: string;
  bankAccountType: string;
  swiftBic: string;
}

export interface IntakeBankResult {
  ok: boolean;
  plan: IntakePlan;
  errors: Partial<
    Record<
      | IntakeFieldKey
      | 'bankCountry'
      | 'currency'
      | 'accountHolderName'
      | 'bankName',
      string
    >
  >;
  record: IntakeBankRecord | null;
}

/** Spaces and hyphens a client may paste between digit groups. */
const strip = (v: string | null | undefined) => (v ?? '').replace(/[\s-]/g, '');

function checkIban(raw: string, country: string): string | null {
  const v = compact(raw);
  if (!isValidIban(v)) return 'Please check the IBAN; it is not valid.';
  if (v.slice(0, 2) !== country)
    return 'The IBAN does not match the bank country.';
  return null;
}

/** IBAN when it looks like one for this country, else a plain number. */
function splitIdentifier(
  raw: string,
  country: string
): { iban: string; accountNumber: string; error: string | null } {
  const v = compact(raw);
  if (IBAN_LENGTHS[country] && v.slice(0, 2) === country) {
    return { iban: v, accountNumber: '', error: checkIban(v, country) };
  }
  if (!/^[A-Z0-9]{4,34}$/.test(v))
    return {
      iban: '',
      accountNumber: '',
      error: 'Please enter 4 to 34 letters or digits.',
    };
  return { iban: '', accountNumber: strip(raw), error: null };
}

/** Validate the step and map it to claim columns. */
export function validateIntakeBank(input: IntakeBankInput): IntakeBankResult {
  const bankCountry = (input.bankCountry ?? '').trim().toUpperCase();
  const plan = intakePlan(bankCountry, input.currency);
  const errors: IntakeBankResult['errors'] = {};
  if (!CODE.test(bankCountry))
    errors.bankCountry = 'Please choose the country of your bank.';
  if (!plan.requestedCurrency)
    errors.currency = 'Please choose the currency you would like.';
  if (!input.accountHolderName?.trim())
    errors.accountHolderName = 'Please enter the account holder.';
  if (!input.bankName?.trim()) errors.bankName = 'Please enter the bank name.';
  if (!plan.canSave) {
    if (plan.branch === 'restricted_review')
      errors.bankCountry = INTAKE_COPY.review;
    return { ok: false, plan, errors, record: null };
  }

  const record: IntakeBankRecord = {
    bankCountry,
    requestedCurrency: plan.requestedCurrency,
    preferredCurrency: plan.transferCurrency ?? plan.requestedCurrency,
    accountHolderName: input.accountHolderName.trim(),
    bankName: input.bankName.trim(),
    iban: '',
    accountNumber: '',
    bankRoutingCode: '',
    bsb: '',
    bankAccountType: '',
    swiftBic: '',
  };
  const profile = intakeProfileFor(plan.requestedCurrency, bankCountry);
  const missing = (f: IntakeField) =>
    `Please enter the ${f.label.replace(/ \(.*\)$/, '')}.`;

  for (const f of plan.fields) {
    const raw =
      f.key === 'account'
        ? input.account
        : f.key === 'routing'
          ? input.routing
          : f.key === 'accountType'
            ? input.accountType
            : f.key === 'iban'
              ? input.iban
              : f.key === 'swiftBic'
                ? input.swiftBic
                : input.identifier;
    const value = (raw ?? '').trim();
    if (!value) {
      if (f.required)
        errors[f.key] =
          f.key === 'accountType'
            ? 'Please choose the account type.'
            : missing(f);
      continue;
    }
    switch (f.key) {
      case 'account': {
        const rule = profile!.account;
        if (rule.kind === 'iban') {
          const err = checkIban(value, bankCountry);
          if (err || !rule.pattern.test(compact(value)))
            errors.account = err ?? `Please check the IBAN (${rule.format}).`;
          else record.iban = compact(value);
        } else {
          const v = strip(value);
          const ok =
            rule.pattern.test(v) && (rule.kind !== 'clabe' || isValidClabe(v));
          if (!ok)
            errors.account = `Please check the ${rule.label.toLowerCase()}: ${rule.format}`;
          else record.accountNumber = v;
        }
        break;
      }
      case 'routing': {
        const rule = profile!.routing!;
        const v = strip(value).toUpperCase();
        if (!rule.pattern.test(v))
          errors.routing = `Please check the ${rule.label}: ${rule.format}`;
        else record.bankRoutingCode = v;
        break;
      }
      case 'accountType':
        if (!has(ACCOUNT_TYPE_OPTIONS, value))
          errors.accountType = 'Please choose the account type.';
        else record.bankAccountType = value;
        break;
      case 'iban': {
        const err = checkIban(value, bankCountry);
        if (err) errors.iban = err;
        else record.iban = compact(value);
        break;
      }
      case 'swiftBic':
        if (!isValidBic(value))
          errors.swiftBic =
            'Please enter a valid SWIFT/BIC (8 or 11 characters).';
        else record.swiftBic = compact(value);
        break;
      case 'identifier': {
        const s = splitIdentifier(value, bankCountry);
        if (s.error) errors.identifier = s.error;
        else {
          record.iban = s.iban;
          record.accountNumber = s.accountNumber;
        }
        break;
      }
    }
  }
  // Older readers (V0901 direct route, payout review flags) use bsb.
  if (plan.branch === 'mapped' && plan.requestedCurrency === 'AUD')
    record.bsb = record.bankRoutingCode;

  const ok = Object.keys(errors).length === 0;
  return { ok, plan, errors, record: ok ? record : null };
}

/**
 * Release-step label for a stored routing code: the four the release form
 * can prefill, else the profile's own label (shown, not prefilled).
 */
export function routingLabelFor(
  currency: string | null | undefined
): string | null {
  const c = normaliseIntakeCurrency(currency);
  const known: Record<string, string> = {
    AUD: 'BSB',
    USD: 'Routing number',
    INR: 'IFSC',
    GBP: 'Sort code',
  };
  return known[c] ?? INTAKE_PROFILES[c]?.routing?.label ?? null;
}

/** Currency to suggest for a bank country, only when unambiguous. */
export function suggestedCurrency(bankCountry: string): string | null {
  const c = bankCountry.toUpperCase();
  if (has(EURO_AREA, c)) return 'EUR';
  const hits = Object.keys(INTAKE_PROFILES).filter(
    (k) => INTAKE_PROFILES[k].bankCountry === c && !INTAKE_PROFILES[k].disabled
  );
  // Only when unambiguous (one profile for the country).
  return hits.length === 1 ? hits[0] : null;
}

/** Euro-area countries plus the microstates that use the euro. */
export const EURO_AREA: readonly string[] = [
  'AT',
  'BE',
  'BG',
  'CY',
  'DE',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PT',
  'SI',
  'SK',
  'AD',
  'MC',
  'SM',
  'VA',
];
