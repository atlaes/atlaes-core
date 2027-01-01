/**
 * Surviving-spouse claims (claim_type 'surviving_spouse'): the late
 * spouse's details and the checks the intake needs before submission.
 *
 * Sources: Figma F2 survivor row S01–S13 (10 Dec 2026), Johannes' review
 * of 14/16/17 Dec and his "GPR-Survivor-Intake-Handover" PDF of 17 Dec:
 *  - the late spouse is the insured person: death certificate + their
 *    passport, confirmed on one screen; their German pension insurance
 *    number lives here only;
 *  - the surviving spouse is the applicant: own passport (expiry and
 *    signature-page checks apply to this one only), own address, payout;
 *  - a marriage certificate issued after the death;
 *  - no "Reply to Refund of Contributions" anywhere in the survivor flow.
 *
 * Two people's records stay apart: the late spouse's details are kept in
 * claims.late_spouse, the applicant's in the existing claim columns.
 */
import { z } from 'zod';

export const SURVIVOR_CLAIM_TYPE = 'surviving_spouse';

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

/** What the client confirms on S03b; every field may be corrected. */
export const lateSpouseSchema = z
  .object({
    firstName: z.string().trim().max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
    /** Surname at birth (V0901 "Geburtsname"). */
    birthName: z.string().trim().max(255).optional(),
    /** Other previous surnames (V0901 "Frühere Namen"). */
    formerNames: z.string().trim().max(255).optional(),
    dateOfBirth: isoDate.optional(),
    placeOfBirth: z.string().trim().max(100).optional(),
    nationality: z.string().trim().max(100).optional(),
    gender: z.enum(['male', 'female', 'other']).optional(),
    dateOfDeath: isoDate.optional(),
    /** As written on the certificate; free text. */
    causeOfDeath: z.string().trim().max(500).optional(),
    /** "I don't know the cause": flagged for review before filing. */
    causeUnknown: z.boolean().optional(),
    /**
     * V0901 section 9.1: death from an accident, occupational disease or
     * service injury. Unset until the client answers; never inferred from
     * the cause.
     */
    deathFromAccident: z.boolean().nullable().optional(),
    /** The late spouse's German pension insurance number (optional). */
    svNummer: z.string().trim().max(50).optional(),
    // The intake does not ask for the rest: staff enter it under "DRV pack
    // data" for the pack of the insured person.
    /** The day the late spouse left Germany. */
    moveOutDate: isoDate.nullable().optional(),
    /** Never left, or nobody knows the day: the field stays empty. */
    leftGermanyUnknown: z.boolean().optional(),
    germanStreet: z.string().trim().max(255).nullable().optional(),
    germanPostalCode: z.string().trim().max(20).nullable().optional(),
    germanCity: z.string().trim().max(100).nullable().optional(),
    germanContributionMonths: z
      .number()
      .int()
      .min(1)
      .max(600)
      .nullable()
      .optional(),
  })
  .strict();

export type LateSpouseDetails = z.infer<typeof lateSpouseSchema>;

export const compactNumber = (v: string | null | undefined): string =>
  (v ?? '').replace(/[\s\-/.]+/g, '').toUpperCase();

/**
 * The claim with the late spouse's data where a pack looks for the insured
 * person's. The claim's own columns hold what the client entered about
 * themselves when they began an own refund first: never a fallback, a
 * value the late spouse does not have is empty.
 */
export function withInsuredPerson<
  T extends { lateSpouse?: LateSpouseDetails | null },
>(claim: T) {
  const ls = claim.lateSpouse ?? {};
  return {
    ...claim,
    vsnr: compactNumber(ls.svNummer) || null,
    moveOutDate: ls.moveOutDate || null,
    germanStreet: ls.germanStreet || null,
    germanPostalCode: ls.germanPostalCode || null,
    germanCity: ls.germanCity || null,
    germanContributionMonths: ls.germanContributionMonths ?? null,
  };
}

export function isSurvivorClaim(claim: { claimType?: string | null }): boolean {
  return claim.claimType === SURVIVOR_CLAIM_TYPE;
}

/** Documents a survivor claim needs besides the applicant's passport. */
export const SURVIVOR_DOCUMENT_ROLES = [
  'death_certificate',
  'deceased_passport',
  'marriage_certificate',
] as const;

const DOCUMENT_LABELS: Record<
  (typeof SURVIVOR_DOCUMENT_ROLES)[number],
  string
> = {
  death_certificate: 'Death certificate',
  deceased_passport: 'Late spouse’s passport',
  marriage_certificate: 'Marriage certificate',
};

/**
 * The marriage certificate must have been issued after the date of death
 * (handover §06). Both dates YYYY-MM-DD; false when either is missing.
 */
export function marriageCertificateIssuedAfterDeath(
  issueDate: string | null | undefined,
  dateOfDeath: string | null | undefined
): boolean {
  if (!issueDate || !dateOfDeath) return false;
  return issueDate > dateOfDeath;
}

function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Errors that block submitting a survivor claim. Pure: the caller passes
 * the claim fields and the roles of the documents on file.
 */
export function validateSurvivorIntake(
  claim: {
    lateSpouse?: LateSpouseDetails | null;
    marriageCertificateIssueDate?: string | null;
  },
  documentRoles: string[],
  now: Date = new Date()
): string[] {
  const errors: string[] = [];
  const ls = claim.lateSpouse ?? {};

  if (!ls.firstName) errors.push('Late spouse’s given names are required');
  if (!ls.lastName) errors.push('Late spouse’s surname is required');
  if (!ls.dateOfBirth) errors.push('Late spouse’s date of birth is required');
  if (!ls.placeOfBirth) errors.push('Late spouse’s place of birth is required');
  if (!ls.nationality) errors.push('Late spouse’s nationality is required');
  if (!ls.gender) errors.push('Late spouse’s gender is required');
  if (!ls.dateOfDeath) errors.push('Date of death is required');
  if (ls.dateOfDeath && ls.dateOfDeath > today(now))
    errors.push('Date of death cannot be in the future');
  if (ls.dateOfBirth && ls.dateOfDeath && ls.dateOfDeath < ls.dateOfBirth)
    errors.push('Date of death cannot be before the date of birth');
  if (!ls.causeOfDeath && !ls.causeUnknown)
    errors.push('Cause of death is required, or tick “I don’t know the cause”');
  if (ls.deathFromAccident === undefined || ls.deathFromAccident === null)
    errors.push(
      'Please answer whether your late spouse died as a result of an accident'
    );

  if (!claim.marriageCertificateIssueDate)
    errors.push('Marriage certificate date of issue is required');
  else if (
    ls.dateOfDeath &&
    !marriageCertificateIssuedAfterDeath(
      claim.marriageCertificateIssueDate,
      ls.dateOfDeath
    )
  )
    errors.push(
      'The marriage certificate must have been issued after the date of death'
    );

  for (const role of SURVIVOR_DOCUMENT_ROLES) {
    if (!documentRoles.includes(role))
      errors.push(`${DOCUMENT_LABELS[role]} is required`);
  }
  return errors;
}

/** Fields compared between the death certificate and the late spouse's passport. */
interface PersonReading {
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
}

const norm = (s: string) => {
  const plain = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  // Letters and digits of any script, so dates and non-Latin names compare.
  return plain.replace(/[^\p{L}\p{N}]/gu, '');
};

/** Both values are there and differ beyond case, accents and punctuation. */
export function readingsDiffer(
  x: string | null | undefined,
  y: string | null | undefined
): boolean {
  return !!x && !!y && norm(x) !== norm(y);
}

/**
 * Review notes for ops before filing (handover §05): an unknown cause of
 * death, and details that differ between the death certificate and the
 * late spouse's passport. Both readings stay on their documents; nothing
 * here changes a confirmed value.
 */
export function survivorReviewNotes(args: {
  lateSpouse?: LateSpouseDetails | null;
  deathCertificate?: PersonReading | null;
  deceasedPassport?: PersonReading | null;
}): string[] {
  const notes: string[] = [];
  if (args.lateSpouse?.causeUnknown)
    notes.push(
      'Cause of death unknown: check the death certificate before filing.'
    );
  const a = args.deathCertificate;
  const b = args.deceasedPassport;
  if (a && b) {
    if (readingsDiffer(a.lastName, b.lastName))
      notes.push(
        'Surname differs between the death certificate and the late spouse’s passport.'
      );
    if (readingsDiffer(a.firstName, b.firstName))
      notes.push(
        'Given names differ between the death certificate and the late spouse’s passport.'
      );
    if (readingsDiffer(a.dateOfBirth, b.dateOfBirth))
      notes.push(
        'Date of birth differs between the death certificate and the late spouse’s passport.'
      );
  }
  return notes;
}
