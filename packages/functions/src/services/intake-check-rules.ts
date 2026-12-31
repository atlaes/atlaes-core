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
import { readMrz } from './passport-mrz';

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
  if (
    /^(?:(?:national_)?(?:id|identity)(?:_card)?|national_identity(?:_card)?)$/.test(
      type
    )
  )
    return 'national_id';
  return null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (value: unknown): string | null => {
  const day = typeof value === 'string' ? value.slice(0, 10) : '';
  return DAY.test(day) ? day : null;
};

export interface PassportScan {
  nationalId: boolean;
  /** `certain`: from the machine-readable line, its check digits right. */
  expiry: { date: string; certain: boolean } | null;
  /**
   * The passport was replaced after the order and none of the new files is
   * known to be a passport: what the one before it was. Null otherwise.
   */
  unreadAfter: 'national_id' | 'other' | null;
}

const typeOf = (ocrData: unknown) =>
  (ocrData as { documentType?: unknown } | null)?.documentType;

/**
 * What the claim's passport files say. `current`: documents.ocr_data of the
 * files on the claim, the newest first; `earlier`: of the replaced ones.
 */
export function passportScan(
  current: readonly unknown[],
  earlier: readonly unknown[]
): PassportScan {
  const ofType = (type: IdentityDocumentType) =>
    current.find((d) => typeOf(d) === type);
  const passport = ofType('passport');
  const card = passport ? undefined : ofType('national_id');
  const scan = (passport ?? card ?? current.find((d) => !!d) ?? {}) as {
    passportExpiryDate?: unknown;
    mrz2?: unknown;
  };
  const date = dayOf(scan.passportExpiryDate);
  return {
    nationalId: !!card,
    expiry: date
      ? {
          date,
          certain:
            typeof scan.mrz2 === 'string' &&
            readMrz(scan.mrz2)?.expiryDate === date,
        }
      : null,
    unreadAfter:
      passport || card || !current.length || !earlier.length
        ? null
        : earlier.some((d) => typeOf(d) === 'national_id')
          ? 'national_id'
          : 'other',
  };
}

// -------------------------------------------------------------- the address

const NUMBER = String.raw`\s*(?:n[o°º]\.?|nr\.?|#|:)?\s*\d`;
/** Clear on their own. */
const PO_BOX_WORDS = [
  String.raw`(?:g\.?\s*)?p\.?\s*o\.?\s*[-.]?\s*box`,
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
  'поштански\\s+(?:фах|преградак)',
  'поштенски\\s+фах',
];
/** Only with a number behind them: short, or words of their own. */
const PO_BOX_NUMBERED = [
  String.raw`p\.?\s?o\.?\s?b\.?`,
  'pmb',
  'b\\.?\\s?p\\.?',
  'apartado',
  'casilla',
  'postboks',
  'mail\\s*bag',
  'п\\.\\s?фах',
  'p\\.\\s?k\\.?',
];
/** Without dots up to four digits: "PK 75500" is a Pakistani postcode. */
const PO_BOX_PK = String.raw`pk\s*\d{1,4}(?!\d)`;
const PO_BOX = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:${PO_BOX_WORDS.join('|')})(?![\\p{L}])|(?:${PO_BOX_NUMBERED.join('|')})${NUMBER}|${PO_BOX_PK})`,
  'iu'
);

/** A PO box stands anywhere in the address lines. */
export const hasPoBox = (...lines: (string | null | undefined)[]): boolean =>
  lines.some((l) => !!l && PO_BOX.test(l));

// ------------------------------------------------------------- the findings

export interface IntakeFacts {
  scan: PassportScan;
  /** As typed in the application, or corrected by staff. */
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
    refuse = 'You cannot continue with it.',
    mode = modes[key]
  ) =>
    out.push({
      key,
      step,
      mode,
      title,
      text: `${ask} ${mode === 'refuse' ? refuse : warn}`,
      staff,
    });

  if (f.scan.nationalId)
    add(
      'national_id',
      'passportUpload',
      'the passport upload looks like a national ID card',
      'This looks like a national ID card, not a passport',
      'Please upload the photo page of your passport if you have one.'
    );
  const typed = dayOf(f.passportExpiryDate);
  const scanned = f.scan.expiry;
  if (scanned && scanned.date < f.today) {
    const corrected = !!typed && typed >= f.today;
    add(
      'expired_passport',
      'passportUpload',
      `the passport expired on ${scanned.date}`,
      'This passport has expired',
      `${
        corrected
          ? `The upload shows the expiry date ${scanned.date}, and you entered ${typed}.`
          : `The expiry date is ${scanned.date}.`
      } If the date is wrong, please ${
        scanned.certain ? 'upload a clearer photo' : 'correct it'
      }. If you have a newer passport, please upload that one.`,
      undefined,
      undefined,
      // Read from the printed text only, the date may be misread: the
      // client's correction lets them go on, and staff decide.
      corrected && !scanned.certain ? 'warn' : undefined
    );
  } else if (typed && typed < f.today)
    add(
      'expired_passport',
      'passportUpload',
      `the passport expired on ${typed}`,
      'This passport has expired',
      `The expiry date is ${typed}. If the date is wrong, please correct it. If you have a newer passport, please upload that one.`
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

export interface StaffNote {
  key: string;
  text: string;
  /** What the note is about, where the text does not say it. */
  about?: string;
}

/** What staff have to know besides the client's warnings. */
export function staffNotes(
  f: IntakeFacts,
  findings: IntakeFinding[]
): StaffNote[] {
  const notes: StaffNote[] = findings.map((x) => ({
    key: x.key,
    text: x.staff,
    ...(x.key === 'po_box'
      ? { about: `${f.addressLine1 ?? ''}\n${f.addressLine2 ?? ''}` }
      : {}),
  }));
  const typed = dayOf(f.passportExpiryDate);
  const scanned = f.scan.expiry?.date;
  if (typed && scanned && typed !== scanned)
    notes.push({
      key: 'expiry_differs',
      text: `the passport scan says it expires on ${scanned}, the application says ${typed}`,
    });
  if (f.scan.unreadAfter)
    notes.push({
      key: 'passport_unread',
      text: `the passport was replaced${
        f.scan.unreadAfter === 'national_id'
          ? ' (the file before looked like a national ID card)'
          : ''
      } and the new file was not recognised automatically: check that it is a passport and has not expired`,
    });
  if (f.localPension && !f.localPension.answer)
    notes.push({
      key: 'local_pension_missing',
      text: `the client was not asked about the state pension system of ${countryName(f.localPension.country)}: find out if they pay into it`,
    });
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
