// VERBATIM COPY of packages/functions/src/services/payout-flow/release-methods.ts
// (the payout release screens). Keep both files identical below this line.
/**
 * Payout methods of the release step and the bank fields each one needs
 * ("Refund decision & payout release" v1.5, screens 3 and 3a; field rules
 * from GPR-Payout-Fields-v2.json, `release_required`).
 *
 * The client says where the account is and in which currency, chooses a
 * method, then gives only the fields of that method:
 *
 *  B  managed conversion (SummitFX via TransferMate) into the account's
 *     currency: the fields of the currency's profile
 *  C  euros by SWIFT: one account identifier, BIC and the bank's address,
 *     never local routing codes or the account type
 *  A  euros by SEPA to the client's own account: IBAN
 *
 * (The spec calls these A, B and C; the letters here are the stored ones.)
 *
 * Pure. The GPR app keeps a verbatim copy at
 * apps/gpr/components/account/payout/release-methods.ts (checked by
 * release-methods.test.ts).
 */

import {
  IBAN_LENGTHS,
  SEPA_COUNTRIES,
  compact,
  formatIban,
  isValidAbaRouting,
  isValidBic,
  isValidClabe,
  isValidIban,
  type NormalizedAccount,
  type PayoutRoute,
} from './bank-validation';
import { PHONE_REQUIRED, TAX_ID_REQUIRED } from './currency-routing';
import {
  ACCOUNT_TYPE_OPTIONS,
  INTAKE_PROFILES,
  PAYOUT_CURRENCIES,
  PAYOUT_REVIEW_COUNTRIES,
  eurRouteFor,
  routingLabelFor,
  type IntakeProfile,
} from './intake-profiles';

export interface Destination {
  /** Bank country, ISO 3166-1 alpha-2. */
  country: string;
  /** Preferred payout currency, ISO 4217. */
  currency: string;
}

/**
 * 'ready': offered. 'check': staff verify the coverage or the required
 * fields first; the method is shown but cannot be chosen.
 */
export interface MethodOffer {
  route: PayoutRoute;
  state: 'ready' | 'check';
}

export interface MethodPlan {
  /** Bank country under a hold: no method and no workaround. */
  restricted: boolean;
  /** A preference we cannot pay out; it stays visible to the client. */
  unsupportedCurrency: string | null;
  /** In display order; none is preselected. */
  methods: MethodOffer[];
}

/** Supported since v1.5; their field rules are checked by staff. */
const ALSO_SUPPORTED: readonly string[] = ['PHP', 'QAR'];

/** Profiles whose provider rules are still to be confirmed. */
const STAFF_CHECK_PROFILES: readonly string[] = ['BDT', 'CNY', 'GHS'];

/**
 * Currencies with a daily ECB reference rate (checked 18 Dec 2026). Without
 * a rate there is no estimate to show, and a conversion must not be signed
 * without one: AED, KES, QAR and others get the euro methods only.
 */
const ECB_QUOTED: readonly string[] =
  'USD JPY CZK DKK GBP HUF PLN RON SEK CHF ISK NOK TRY AUD BRL CAD CNY HKD IDR ILS INR KRW MXN MYR NZD PHP SGD THB ZAR'.split(
    ' '
  );

const has = (list: readonly string[], v: string) => list.indexOf(v) >= 0;

export function managedCurrency(currency: string): boolean {
  const c = (currency || '').toUpperCase();
  return (
    has(ECB_QUOTED, c) && (has(PAYOUT_CURRENCIES, c) || has(ALSO_SUPPORTED, c))
  );
}

function profileFor(d: Destination): IntakeProfile | null {
  const p = INTAKE_PROFILES[d.currency];
  return p && p.bankCountry === d.country ? p : null;
}

/** The field rules for this currency and bank country are confirmed. */
export function managedFieldsKnown(d: Destination): boolean {
  const p = profileFor(d);
  return !!p && !p.disabled && !has(STAFF_CHECK_PROFILES, d.currency);
}

/** `cleared`: staff verified managed conversion for this destination. */
export function planMethods(d: Destination, cleared = false): MethodPlan {
  if (has(PAYOUT_REVIEW_COUNTRIES, d.country))
    return { restricted: true, unsupportedCurrency: null, methods: [] };
  const eur = eurRouteFor(d.country);
  const own: MethodOffer = { route: 'A', state: 'ready' };
  if (d.currency === 'EUR') {
    return {
      restricted: false,
      unsupportedCurrency: null,
      methods:
        eur === 'own_sepa'
          ? [own]
          : [{ route: 'C', state: eur ? 'ready' : 'check' }, own],
    };
  }
  const managed = managedCurrency(d.currency);
  const methods: MethodOffer[] = [];
  if (managed)
    methods.push({
      route: 'B',
      state: cleared || managedFieldsKnown(d) ? 'ready' : 'check',
    });
  if (eur) methods.push({ route: 'C', state: 'ready' });
  methods.push(own);
  return {
    restricted: false,
    unsupportedCurrency: managed ? null : d.currency,
    methods,
  };
}

// ---------------------------------------------------------------- fields

export type ReleaseFieldKey =
  | 'account'
  | 'routing'
  | 'bic'
  | 'accountType'
  | 'taxId'
  | 'phone'
  | 'region'
  | 'postalCode'
  | 'bankStreet'
  | 'bankCity'
  | 'bankPostalCode'
  | 'bankRegion';

export interface ReleaseField {
  key: ReleaseFieldKey;
  label: string;
  required: boolean;
  hint?: string;
  options?: readonly string[];
}

export type ReleaseBankInput = {
  accountHolder: string;
  bank: string;
} & Partial<Record<ReleaseFieldKey, string | null>> & {
    /** SWIFT: the account can receive international transfers in euros. */
    eurConfirmed?: boolean;
  };

export type ReleaseBankErrors = Partial<
  Record<
    ReleaseFieldKey | 'accountHolder' | 'bank' | 'eurConfirmed' | 'country',
    string
  >
>;

/** Fields on top of account and local code (`release_required`). */
const EXTRA: Record<string, readonly ReleaseFieldKey[]> = {
  AED: ['bic', 'postalCode'],
  AUD: ['region', 'postalCode'],
  BDT: ['phone', 'taxId'],
  BRL: ['bic', 'taxId', 'phone'],
  CAD: ['region', 'postalCode'],
  CHF: ['bic'],
  CNY: ['bic'],
  EGP: ['bic'],
  GHS: ['bic'],
  IDR: ['bic'],
  JPY: ['bic'],
  KES: ['bic'],
  KRW: ['bic', 'phone'],
  MXN: ['bic', 'postalCode'],
  NZD: ['region', 'postalCode'],
  SAR: ['bic'],
  SGD: ['bic'],
  THB: ['bic'],
  USD: ['postalCode'],
  ZAR: ['bic'],
};

/** Local code or BIC, one of the two is enough. */
const ROUTING_OR_BIC: readonly string[] = ['MXN', 'SGD'];

/** Countries without postal codes: the bank address needs none. */
// prettier-ignore
const NO_POSTAL_CODE: readonly string[] = [
  'AE', 'AG', 'AO', 'AW', 'BF', 'BI', 'BJ', 'BO', 'BS', 'BW', 'BZ', 'CD',
  'CF', 'CG', 'CI', 'CK', 'CM', 'DJ', 'DM', 'ER', 'FJ', 'GA', 'GD', 'GH',
  'GM', 'GN', 'GQ', 'GY', 'HK', 'IE', 'JM', 'KE', 'KI', 'KM', 'KN', 'KP',
  'LC', 'LY', 'ML', 'MO', 'MR', 'MW', 'NA', 'NR', 'NU', 'PA', 'QA', 'RW',
  'SB', 'SC', 'SL', 'SO', 'SR', 'ST', 'SY', 'TD', 'TF', 'TG', 'TK', 'TL',
  'TO', 'TT', 'TV', 'TZ', 'UG', 'VU', 'YE', 'ZW',
];
const REGION_REQUIRED: readonly string[] = ['US', 'CA', 'AU'];

const LABELS: Record<ReleaseFieldKey, string> = {
  account: 'Account number',
  routing: 'Bank code',
  bic: 'SWIFT/BIC',
  accountType: 'Account type',
  taxId: 'Tax ID',
  phone: 'Mobile number',
  region: 'Your state, province or region',
  postalCode: 'Your postal code',
  bankStreet: 'Bank street address',
  bankCity: 'Bank city',
  bankPostalCode: 'Bank postal code',
  bankRegion: 'Bank state or region',
};

const HINTS: Partial<Record<ReleaseFieldKey, string>> = {
  bic: '8 or 11 characters',
  accountType: 'Ask your bank how it classifies the account.',
  phone: 'With the country code, for example +82 10 1234 5678',
  region: 'From your home address',
  postalCode: 'From your home address',
  bankStreet: 'From your bank’s instructions, never your home address',
};

function field(
  key: ReleaseFieldKey,
  over: Partial<ReleaseField> = {}
): ReleaseField {
  const f: ReleaseField = { key, label: LABELS[key], required: true };
  if (HINTS[key]) f.hint = HINTS[key];
  if (key === 'accountType') f.options = ACCOUNT_TYPE_OPTIONS;
  return { ...f, ...over };
}

/** The method's own fields; account holder and bank name come on top. */
export function releaseFields(
  route: PayoutRoute,
  d: Destination
): ReleaseField[] {
  if (route === 'A') return [field('account', { label: 'IBAN' })];
  if (route === 'C') {
    const noCode = has(NO_POSTAL_CODE, d.country);
    return [
      field('account', { label: 'Account number or IBAN' }),
      field('bic'),
      field('bankStreet'),
      field('bankCity'),
      field('bankPostalCode', {
        required: !noCode,
        hint: noCode ? 'Where used' : undefined,
      }),
      field('bankRegion', {
        required: has(REGION_REQUIRED, d.country),
        hint: has(REGION_REQUIRED, d.country) ? undefined : 'Where required',
      }),
    ];
  }
  const p = profileFor(d);
  if (!p) {
    // Cleared by staff without a profile: the general fields.
    const out = [
      field('account', {
        label: IBAN_LENGTHS[d.country] ? 'IBAN' : 'Account number',
      }),
      field('bic'),
    ];
    if (has(TAX_ID_REQUIRED, d.currency)) out.push(field('taxId'));
    if (has(PHONE_REQUIRED, d.currency)) out.push(field('phone'));
    return out;
  }
  const either = has(ROUTING_OR_BIC, d.currency);
  // The rest of a format text is a note for us, not for the client.
  const rule = (format: string) => format.split('. ')[0];
  const out = [
    field('account', {
      label: p.account.label,
      hint: p.account.kind === 'iban' ? undefined : rule(p.account.format),
    }),
  ];
  if (p.routing)
    out.push(
      field('routing', {
        label: p.routing.label,
        hint: either
          ? `${rule(p.routing.format)}. Give this or the SWIFT/BIC.`
          : rule(p.routing.format),
        required: !either,
      })
    );
  if (has(p.show, 'accountType')) out.push(field('accountType'));
  for (const key of EXTRA[d.currency] ?? [])
    out.push(
      field(key, {
        ...(key === 'bic' && either ? { required: false } : {}),
        ...(key === 'taxId' && d.currency === 'BRL'
          ? { label: 'CPF', hint: '11 digits' }
          : {}),
      })
    );
  return out;
}

// ------------------------------------------------------------ validation

/** Spaces and hyphens a client may paste between digit groups. */
const strip = (v: string) => v.replace(/[\s-]/g, '');

/** A bank name, not an account number pasted into the wrong field. */
export function isBankName(v: string): boolean {
  const s = v.trim();
  return (
    s.length >= 2 &&
    /[^\s\d.,\-/]{2}/.test(s) &&
    !/\d{6}/.test(strip(s)) &&
    !isValidIban(s)
  );
}

/** Country of the account: from the IBAN for SEPA, else as chosen. */
export function accountCountry(
  route: PayoutRoute,
  d: Destination,
  account: string | null | undefined
): string {
  return route === 'A' ? compact(account).slice(0, 2) : d.country;
}

export interface ReleaseBankResult {
  ok: boolean;
  errors: ReleaseBankErrors;
  account: NormalizedAccount | null;
}

export function validateReleaseBank(
  route: PayoutRoute,
  d: Destination,
  input: ReleaseBankInput
): ReleaseBankResult {
  const errors: ReleaseBankErrors = {};
  const fields = releaseFields(route, d);
  const label = (k: ReleaseFieldKey) => {
    const f = fields.filter((x) => x.key === k)[0];
    const l = f ? f.label : LABELS[k];
    return /^[A-Z]{2}/.test(l) ? l : l.charAt(0).toLowerCase() + l.slice(1);
  };
  const invalid = (k: ReleaseFieldKey) =>
    (errors[k] = `Enter a valid ${label(k).replace(/^your /, '')}`);
  const value = (k: ReleaseFieldKey) => (input[k] ?? '').toString().trim();
  const profile = route === 'B' ? profileFor(d) : null;

  if (!input.accountHolder?.trim())
    errors.accountHolder = 'Enter the account holder’s name';
  if (!isBankName(input.bank ?? '')) errors.bank = 'Enter the bank’s name';

  for (const f of fields)
    if (f.required && !value(f.key)) {
      if (f.key === 'accountType') errors.accountType = 'Choose one';
      else invalid(f.key);
    }

  let iban: string | null = null;
  let number: string | null = null;
  const raw = value('account');
  if (raw && !errors.account) {
    const v = compact(raw);
    const isIban = (country: string) =>
      isValidIban(v) && v.slice(0, 2) === country;
    if (route === 'A') {
      if (!isValidIban(v)) invalid('account');
      else if (!SEPA_COUNTRIES.has(v.slice(0, 2)))
        errors.account =
          'This account cannot receive euros by SEPA. Enter an IBAN from a SEPA country.';
      else iban = formatIban(v);
    } else if (profile) {
      const rule = profile.account;
      if (rule.kind === 'iban') {
        if (isIban(d.country) && rule.pattern.test(v)) iban = formatIban(v);
        else invalid('account');
      } else {
        const s = strip(raw);
        if (rule.pattern.test(s) && (rule.kind !== 'clabe' || isValidClabe(s)))
          number = s;
        else invalid('account');
      }
    } else if (IBAN_LENGTHS[d.country] && v.slice(0, 2) === d.country) {
      if (isIban(d.country)) iban = formatIban(v);
      else invalid('account');
    } else if (
      /^[A-Z0-9]{4,34}$/.test(v) &&
      !(route === 'B' && IBAN_LENGTHS[d.country])
    )
      number = strip(raw);
    else invalid('account');
  }

  const routing = strip(value('routing')).toUpperCase();
  if (
    profile?.routing &&
    routing &&
    (!profile.routing.pattern.test(routing) ||
      (d.currency === 'USD' && !isValidAbaRouting(routing)))
  )
    invalid('routing');
  const bic = compact(value('bic'));
  const bicUsed = fields.some((f) => f.key === 'bic');
  if (bicUsed && bic && !isValidBic(bic)) invalid('bic');
  if (
    profile &&
    has(ROUTING_OR_BIC, d.currency) &&
    !routing &&
    !bic &&
    !errors.bic
  )
    errors.bic = `Enter the ${label('routing')} or the SWIFT/BIC`;
  // NZ: 16 characters already start with bank and branch.
  if (
    d.currency === 'NZD' &&
    number &&
    number.length === 16 &&
    routing &&
    number.slice(0, 6) !== routing
  )
    errors.account =
      'The account number does not start with your bank and branch code';

  const accountType = value('accountType');
  if (profile && accountType && !has(ACCOUNT_TYPE_OPTIONS, accountType))
    errors.accountType = 'Choose one';
  const uses = (k: ReleaseFieldKey) => fields.some((f) => f.key === k);
  const taxId = value('taxId').replace(/[\s./-]/g, '');
  if (uses('taxId') && taxId) {
    const ok =
      d.currency === 'BRL'
        ? /^\d{11}$/.test(taxId)
        : d.currency === 'BDT'
          ? /^\d{12}$/.test(taxId)
          : /^[A-Za-z0-9]{4,20}$/.test(taxId);
    if (!ok) invalid('taxId');
  }
  const phone = value('phone').replace(/[\s()-]/g, '');
  if (uses('phone') && phone && !/^\+\d{7,15}$/.test(phone)) invalid('phone');
  if (route === 'C' && input.eurConfirmed !== true)
    errors.eurConfirmed = 'Confirm that this account can receive euros';

  if (Object.keys(errors).length) return { ok: false, errors, account: null };
  const text = (k: ReleaseFieldKey) => (uses(k) && value(k)) || null;
  return {
    ok: true,
    errors,
    account: {
      accountHolder: input.accountHolder.trim(),
      bank: input.bank.trim(),
      country: accountCountry(route, d, raw),
      currency: route === 'A' ? 'EUR' : d.currency,
      iban,
      bic: bicUsed && bic ? bic : null,
      accountNumber: iban ?? number,
      routingLabel:
        profile?.routing && routing
          ? (routingLabelFor(d.currency) ?? profile.routing.label)
          : null,
      routingValue: profile?.routing && routing ? routing : null,
      ...(text('accountType') ? { accountType: text('accountType') } : {}),
      ...(uses('taxId') && taxId ? { taxId } : {}),
      ...(uses('phone') && phone ? { phone } : {}),
      ...(text('region') ? { region: text('region') } : {}),
      ...(text('postalCode') ? { postalCode: text('postalCode') } : {}),
      ...(route === 'C'
        ? {
            bankAddress: {
              street: value('bankStreet'),
              city: value('bankCity'),
              postalCode: text('bankPostalCode'),
              region: text('bankRegion'),
            },
          }
        : {}),
    },
  };
}

// --------------------------------------------------------------- prefill

/** The parts of a saved account that fit the chosen method. */
export function prefillFor(
  route: PayoutRoute,
  d: Destination,
  saved: Partial<NormalizedAccount> | null,
  address: { postalCode: string | null } = { postalCode: null }
): ReleaseBankInput {
  const a = saved ?? {};
  const base: ReleaseBankInput = {
    accountHolder: a.accountHolder ?? '',
    bank: '',
  };
  const id = a.iban || a.accountNumber || '';
  if (route === 'A') {
    const v = compact(id);
    return isValidIban(v) && SEPA_COUNTRIES.has(v.slice(0, 2))
      ? { ...base, bank: a.bank ?? '', account: formatIban(v) }
      : base;
  }
  if ((a.country ?? '') !== d.country)
    return route === 'B' ? { ...base, postalCode: address.postalCode } : base;
  const same: ReleaseBankInput = {
    ...base,
    bank: a.bank ?? '',
    account: id,
    bic: a.bic ?? '',
  };
  if (route === 'C')
    return {
      ...same,
      bankStreet: a.bankAddress?.street ?? '',
      bankCity: a.bankAddress?.city ?? '',
      bankPostalCode: a.bankAddress?.postalCode ?? '',
      bankRegion: a.bankAddress?.region ?? '',
    };
  return {
    ...same,
    routing: a.routingValue ?? '',
    accountType: a.accountType ?? '',
    taxId: a.taxId ?? '',
    phone: a.phone ?? '',
    region: a.region ?? '',
    postalCode: a.postalCode ?? address.postalCode ?? '',
  };
}

/** "Indian rupees"; the code when the platform has no name for it. */
export function currencyName(code: string): string {
  try {
    const part = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: code,
      currencyDisplay: 'name',
    })
      .formatToParts(2)
      .filter((p) => p.type === 'currency')[0];
    return part ? part.value : code;
  } catch {
    return code;
  }
}

/** Last four characters of the account identifier. */
export function lastFour(
  a: { iban?: string | null; accountNumber?: string | null } | null
): string | null {
  const v = compact(a?.iban || a?.accountNumber);
  return v.length >= 4 ? v.slice(-4) : null;
}
