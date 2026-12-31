/**
 * Pure rules of an identity correction (services/identity-corrections.ts):
 * which fields staff may correct, what a valid value is, and which papers
 * show the field.
 */

import type {
  IdentityChange,
  IdentityPerson,
  SignedDocument,
} from '../drizzle/schema/identity-corrections';
import { replyTypeFor } from './drv-pack/pack';
import { countryIso } from './law-firm-pack';
import { isIsoDate } from './payout-flow/deadlines';

export const IDENTITY_FIELDS = {
  firstName: 'First name',
  lastName: 'Last name',
  birthName: 'Name at birth',
  formerNames: 'Other former names',
  dateOfBirth: 'Date of birth',
  placeOfBirth: 'Place of birth',
  nationality: 'Nationality',
  passportNumber: 'Passport number',
  passportIssueDate: 'Passport issue date',
  passportExpiryDate: 'Passport expiry date',
} as const;
export type IdentityField = keyof typeof IDENTITY_FIELDS;

const DATES: readonly IdentityField[] = [
  'dateOfBirth',
  'passportIssueDate',
  'passportExpiryDate',
];
const MAY_BE_EMPTY: readonly IdentityField[] = ['birthName', 'formerNames'];
const PASSPORT: readonly IdentityField[] = [
  'passportNumber',
  'passportIssueDate',
  'passportExpiryDate',
];

/** The late spouse's passport is only on file as a document. */
export function fieldsOf(person: IdentityPerson): IdentityField[] {
  const all = Object.keys(IDENTITY_FIELDS) as IdentityField[];
  return person === 'applicant'
    ? all
    : all.filter((f) => !PASSPORT.includes(f));
}

/** The value as it is stored, or why it cannot be. */
export function cleanValue(
  field: IdentityField,
  value: string | null,
  today: string
): { value: string | null } | { problem: string } {
  const label = IDENTITY_FIELDS[field];
  const v = value?.normalize('NFC').trim().replace(/\s+/g, ' ') || null;
  if (!v)
    return MAY_BE_EMPTY.includes(field)
      ? { value: null }
      : { problem: `${label} cannot be empty` };
  if (DATES.includes(field)) {
    if (!isIsoDate(v)) return { problem: `${label} is not a valid date` };
    if (field !== 'passportExpiryDate' && v > today)
      return { problem: `${label} cannot be in the future` };
    return { value: v };
  }
  if (v.length > (field === 'passportNumber' ? 50 : 100))
    return { problem: `${label} is too long` };
  if (field === 'nationality' && !countryIso(v))
    return { problem: 'Nationality is not a known country' };
  return { value: v };
}

const NAMES = ['firstName', 'lastName'];
/** Fields each paper of the pack prints (services/drv-pack/pack.ts). */
const SHOWS: Record<string, readonly string[]> = {
  cover: [...NAMES, 'dateOfBirth', 'nationality'],
  v0901: [
    ...NAMES,
    'birthName',
    'formerNames',
    'dateOfBirth',
    'placeOfBirth',
    'nationality',
  ],
  a1310: NAMES,
  poa: [...NAMES, 'dateOfBirth', 'passportNumber'],
  a1002: [
    ...NAMES,
    'birthName',
    'dateOfBirth',
    'placeOfBirth',
    'nationality',
    'passportNumber',
    'passportIssueDate',
    'passportExpiryDate',
  ],
};
const PAPER_LABELS: Record<string, string> = {
  cover: 'Cover letter',
  v0901: 'V0901 application',
  a1310: 'A1310 payment form',
  poa: 'Power of attorney',
  reply: 'Reply form (Rückantwort or Willenserklärung)',
  a1002: 'A1002 certificate of life and nationality',
  direct_forms: 'Signed application forms (direct route)',
  survivor_pack: 'Survivor pack (prepared by hand)',
};
export const paperLabel = (key: string): string => PAPER_LABELS[key] ?? key;
/** On a surviving-spouse claim whose pack is built here. */
export const survivorPaperLabel = (key: string): string =>
  key === 'survivor_pack' ? 'Survivor pack (V0901 1.2)' : paperLabel(key);

export interface PaperContext {
  direct: boolean;
  /** The client signed the application online. */
  clientSigned: boolean;
  /** A certified A1002 from before the correction is on file. */
  certifiedA1002: boolean;
  contributionMonths: number | null;
}

const replyFor = (nationality: string | null, months: number | null) => {
  const iso = countryIso(nationality);
  return iso ? replyTypeFor(iso, months ?? 0) : 'none';
};

/**
 * The corrected applicant now needs another reply form: a paper the client
 * never saw. It prints no identity data itself, only its kind changes.
 */
function replyChanged(
  changes: IdentityChange[],
  months: number | null
): boolean {
  const c = changes.find((x) => x.field === 'nationality');
  if (!c) return false;
  const now = replyFor(c.after, months);
  return now !== 'none' && now !== replyFor(c.before, months);
}

const papersShowing = (changes: IdentityChange[], months: number | null) => [
  ...Object.keys(SHOWS).filter((k) =>
    SHOWS[k].some((f) => changes.some((c) => c.field === f))
  ),
  ...(replyChanged(changes, months) ? ['reply'] : []),
];

/**
 * Papers that need a new signature or certification after a correction of
 * the applicant, on the route the claim has now. The one rule for the
 * preview, the release gates and the pack builders.
 */
export function signedPapers(
  changes: IdentityChange[],
  c: PaperContext
): SignedDocument['key'][] {
  const hit = papersShowing(changes, c.contributionMonths);
  const online: SignedDocument['key'][] = c.direct
    ? hit.length
      ? ['direct_forms']
      : []
    : (['a1310', 'poa', 'reply'] as const).filter((k) => hit.includes(k));
  return [
    ...(c.clientSigned ? online : []),
    ...(c.certifiedA1002 && hit.includes('a1002') ? (['a1002'] as const) : []),
  ];
}

/** Does the application of this claim have a reply form at all? */
export const hasReply = (nationality: string | null, months: number | null) =>
  replyFor(nationality, months) !== 'none';

/** All papers a correction changes, and the signed ones among them. */
export function affectedPapers(
  changes: IdentityChange[],
  claim: PaperContext & { person: IdentityPerson; survivor: boolean }
): { all: string[]; signed: SignedDocument['key'][] } {
  if (claim.person === 'deceased')
    return { all: ['survivor_pack'], signed: [] };
  const hit = papersShowing(changes, claim.contributionMonths);
  const signed = signedPapers(changes, claim);
  return {
    all: [
      ...(claim.survivor ? ['survivor_pack'] : []),
      ...hit,
      ...signed.filter((k) => !hit.includes(k)),
    ],
    signed,
  };
}

export const nameChanged = (changes: IdentityChange[]): boolean =>
  changes.some((c) => NAMES.includes(c.field));

/** Asked in the eligibility check. */
const ELIGIBILITY = ['nationality', 'dateOfBirth'];

/** Things staff should look at; none of them stops the correction. */
export function correctionWarnings(
  changes: IdentityChange[],
  claim: { vsnr: string | null; payout: boolean }
): string[] {
  const out: string[] = [];
  const used = changes.filter((c) => ELIGIBILITY.includes(c.field));
  if (used.length)
    out.push(
      `The eligibility check used the old ${used
        .map((c) => IDENTITY_FIELDS[c.field as IdentityField].toLowerCase())
        .join(
          ' and '
        )}. Check again whether the client is eligible; the result is not changed here.`
    );
  const birth = changes.find((c) => c.field === 'dateOfBirth')?.after;
  const inVsnr = /^\d{2}(\d{6})/.exec(
    claim.vsnr?.replace(/\s/g, '') ?? ''
  )?.[1];
  if (birth && inVsnr) {
    const [y, m, d] = birth.split('-');
    if (inVsnr !== `${d}${m}${y.slice(2)}`)
      out.push(
        'The insurance number (VSNR) contains another birth date. Check the number; it is not changed here.'
      );
  }
  if (claim.payout && nameChanged(changes))
    out.push(
      'The payout details stay as they are: account, recipient and a signed payment instruction are not changed. A manager has to check them.'
    );
  return out;
}
