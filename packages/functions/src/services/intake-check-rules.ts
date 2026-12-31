/**
 * Intake checks of a GPR claim (17 Dec list): a national ID instead of a
 * passport, an expired passport, a PO box as the address, and contributions
 * to the state pension of Türkiye or a former Yugoslav state. Pure; the
 * database part is services/intake-checks.ts.
 *
 * Each check either warns (the client goes on, staff look at it before the
 * approval) or refuses (Settings → Checks in the application). The client
 * has not decided yet which; "warn" is the default for all of them.
 */

import type { ClaimStepName } from '../drizzle/schema/claims';

export const INTAKE_CHECK_KEYS = [
  'national_id',
  'expired_passport',
  'po_box',
  'paying_abroad',
] as const;
export type IntakeCheckKey = (typeof INTAKE_CHECK_KEYS)[number];
export type IntakeMode = 'warn' | 'refuse';
export type IntakeModes = Record<IntakeCheckKey, IntakeMode>;

export const LOCAL_PENSION_ANSWERS = [
  'no',
  'yes-currently',
  'not-any-more',
] as const;
export type LocalPensionAnswer = (typeof LOCAL_PENSION_ANSWERS)[number];

/** Residence here: the question is asked. LOCAL_ASK of the eligibility
 *  check (apps/gpr/lib/eligibility-rules.ts); a test keeps them equal. */
export const LOCAL_PENSION_COUNTRIES: Readonly<Record<string, string>> = {
  TR: 'Türkiye',
  BA: 'Bosnia and Herzegovina',
  XK: 'Kosovo',
  ME: 'Montenegro',
  RS: 'Serbia',
  MK: 'North Macedonia',
};

// ------------------------------------------------------------- the document

export type IdentityDocumentType = 'passport' | 'national_id';

/**
 * What the scan is. The machine-readable line decides (ICAO 9303: "P" for a
 * passport, "I", "A" or "C" for a card); without one, the classification.
 */
export function identityDocumentType(
  classified: string,
  mrz1: string | null | undefined
): IdentityDocumentType | null {
  const line = (mrz1 ?? '').replace(/\s/g, '').toUpperCase();
  if (/^P[A-Z<]/.test(line)) return 'passport';
  if (/^[IAC][A-Z<]/.test(line)) return 'national_id';
  const type = classified
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (type === 'passport') return 'passport';
  if (type === 'national_id') return 'national_id';
  return null;
}

/** documents.ocr_data of the passport upload. */
export const isNationalIdScan = (ocrData: unknown): boolean =>
  (ocrData as { documentType?: unknown } | null)?.documentType ===
  'national_id';

// -------------------------------------------------------------- the address

const NUMBER = String.raw`\s*(?:n[o°º]\.?|nr\.?|#|:)?\s*\d`;
/** Clear on their own. */
const PO_BOX_WORDS = [
  String.raw`p\.?\s*o\.?\s*[-.]?\s*box`,
  String.raw`post(?:al)?\s*(?:office)?\s*box`,
  'postfach',
  'postbus',
  'posta\\s+kutusu',
  'poštanski\\s+(?:pretinac|fah)',
  'postanski\\s+(?:pretinac|fah)',
  'apartado\\s+(?:postal|a[eé]reo|de\\s+correos?)',
  'caixa\\s+postal',
  'casella\\s+postale',
  'casilla\\s+(?:postal|de\\s+correos?)',
  'bo[iî]te\\s+postale',
  'locked\\s+bag',
  'private\\s+(?:mail\\s*)?bag',
  'а/я',
  'абонентский\\s+ящик',
];
/** Only with a number behind them: short, or words of their own. */
const PO_BOX_NUMBERED = [
  'pob',
  'pmb',
  'b\\.?\\s?p\\.?',
  'apartado',
  'casilla',
  'p\\.\\s?k\\.',
];
const PO_BOX = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:${PO_BOX_WORDS.join('|')})(?![\\p{L}])|(?:${PO_BOX_NUMBERED.join('|')})${NUMBER})`,
  'iu'
);

/** A PO box stands anywhere in the address lines. */
export const hasPoBox = (...lines: (string | null | undefined)[]): boolean =>
  lines.some((l) => !!l && PO_BOX.test(l));

// ------------------------------------------------------------- the findings

export interface IntakeFacts {
  /** The scan on the claim is a national ID card. */
  nationalId: boolean;
  passportExpiryDate: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  /** Null: not asked (other country, or a surviving spouse). */
  localPension: { country: string; answer: LocalPensionAnswer | null } | null;
  /** Berlin day. */
  today: string;
}

export interface IntakeFinding {
  key: IntakeCheckKey;
  step: ClaimStepName;
  mode: IntakeMode;
  /** The client reads these. */
  title: string;
  text: string;
  /** Staff read this one. */
  staff: string;
}

const countryName = (iso: string) => LOCAL_PENSION_COUNTRIES[iso] ?? iso;

export function intakeFindings(
  f: IntakeFacts,
  modes: IntakeModes
): IntakeFinding[] {
  const out: IntakeFinding[] = [];
  const add = (
    key: IntakeCheckKey,
    step: ClaimStepName,
    staff: string,
    title: string,
    ask: string,
    warn = 'You can continue. Our team will check this before your application is filed.',
    refuse = 'You cannot continue with it.'
  ) =>
    out.push({
      key,
      step,
      mode: modes[key],
      title,
      text: `${ask} ${modes[key] === 'refuse' ? refuse : warn}`,
      staff,
    });

  if (f.nationalId)
    add(
      'national_id',
      'passportUpload',
      'the passport upload looks like a national ID card',
      'This looks like a national ID card, not a passport',
      'Please upload the photo page of your passport if you have one.'
    );
  const expiry = f.passportExpiryDate?.slice(0, 10) ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry < f.today)
    add(
      'expired_passport',
      'passportUpload',
      `the passport expired on ${expiry}`,
      'This passport has expired',
      `The expiry date is ${expiry}. If the date is wrong, please correct it. If you have a newer passport, please upload that one.`
    );
  if (hasPoBox(f.addressLine1, f.addressLine2))
    add(
      'po_box',
      'currentAddress',
      'the current address looks like a PO box',
      'This looks like a PO box',
      'Please enter the street address where you live if you have one.'
    );
  if (f.localPension?.answer === 'yes-currently')
    add(
      'paying_abroad',
      'currentAddress',
      `the client pays into the state pension system of ${countryName(f.localPension.country)}: the 24-month period starts when that ends`,
      'It may be too early to file',
      // The eligibility check's own sentence for this answer.
      `We do not file while you pay into the state pension system of ${countryName(f.localPension.country)}. The 24-month period starts when those contributions end.`,
      undefined,
      'Please come back then.'
    );
  return out;
}

/** What staff have to know besides the client's warnings. */
export function staffNotes(f: IntakeFacts, findings: IntakeFinding[]) {
  const notes = findings.map((x) => ({ key: x.key as string, text: x.staff }));
  if (f.localPension?.answer === 'not-any-more')
    notes.push({
      key: 'paid_abroad',
      text: `the client paid into the state pension system of ${countryName(f.localPension.country)} after Germany: check that the 24-month period counts from the end of that`,
    });
  return notes;
}

/** V0901: 6.1 contributions abroad, 6.3 compulsorily insured there now. */
export const v0901FromLocalPension = (
  answer: LocalPensionAnswer | null | undefined
): { foreignContributions?: true; currentlyInsuredAbroad?: true } => ({
  ...(answer && answer !== 'no' ? { foreignContributions: true } : {}),
  ...(answer === 'yes-currently' ? { currentlyInsuredAbroad: true } : {}),
});

export const localPensionMissingText = (country: string): string =>
  `Please answer whether you pay into the state pension system of ${countryName(country)}. If you do not see the question, reload the page.`;
