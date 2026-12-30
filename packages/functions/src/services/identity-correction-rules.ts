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
  a1002: 'A1002 certificate of life and nationality',
  direct_forms: 'Signed application forms (direct route)',
  survivor_pack: 'Survivor pack (prepared by hand)',
};
export const paperLabel = (key: string): string => PAPER_LABELS[key] ?? key;

/**
 * The papers with a corrected field. Unsigned ones are built again; a
 * signed one is never reissued with new data under the old signature, and a
 * certified A1002 needs a new original.
 */
export function affectedPapers(
  fields: string[],
  claim: {
    person: IdentityPerson;
    survivor: boolean;
    direct: boolean;
    clientSigned: boolean;
    certifiedA1002: boolean;
  }
): { all: string[]; signed: SignedDocument['key'][] } {
  if (claim.person === 'deceased')
    return { all: ['survivor_pack'], signed: [] };
  const hit = Object.keys(SHOWS).filter((k) =>
    SHOWS[k].some((f) => fields.includes(f))
  );
  const signed: SignedDocument['key'][] = [];
  if (claim.clientSigned && claim.direct && hit.length)
    signed.push('direct_forms');
  if (claim.clientSigned && !claim.direct)
    signed.push(...(['a1310', 'poa'] as const).filter((k) => hit.includes(k)));
  if (claim.certifiedA1002 && hit.includes('a1002')) signed.push('a1002');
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

/** Things staff should look at; none of them stops the correction. */
export function correctionWarnings(
  changes: IdentityChange[],
  claim: { vsnr: string | null; payout: boolean }
): string[] {
  const out: string[] = [];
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
