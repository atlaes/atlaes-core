/**
 * The late spouse on the admin claim page (surviving-spouse claims).
 *
 * For the survivor pack (V0901 1.2, sections 3 and 9) ops
 * need the late spouse's confirmed details, what the documents say
 * next to them, and the review notes of Johannes' survivor handover
 * (17 Dec 2026, §05). Read-only: nothing here changes a confirmed value.
 */
import { desc, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { documents } from '../drizzle/schema/shared';
import { packByHand, withSurvivorPack } from './survivor-pack';
import {
  isSurvivorClaim,
  readingsDiffer,
  SURVIVOR_DOCUMENT_ROLES,
  survivorReviewNotes,
  validateSurvivorIntake,
  type LateSpouseDetails,
} from './survivor-claim';

type SurvivorRole = (typeof SURVIVOR_DOCUMENT_ROLES)[number];
type Reading = Record<string, string>;

export interface LateSpouseField {
  key: string;
  label: string;
  confirmed: string | null;
  deathCertificate: string | null;
  passport: string | null;
  /** A document reads differently from the confirmed value. */
  differs: boolean;
}

export interface LateSpouseState {
  /** The survivor pack is not built here (survivor-pack.ts). */
  packByHand: boolean;
  /** False for every claim that is not a surviving-spouse claim. */
  applicable: boolean;
  fields: LateSpouseField[];
  causeUnknown: boolean;
  /** V0901 9.1; null until the client has answered. */
  deathFromAccident: boolean | null;
  svNummer: string | null;
  /** Read from the documents only; the client does not confirm these. */
  placeOfDeath: string | null;
  passportNumber: string | null;
  marriageCertificateIssueDate: string | null;
  marriageDate: string | null;
  documents: {
    role: SurvivorRole;
    documentId: string;
    fileName: string;
    fileType: string;
  }[];
  notes: string[];
  /** What the intake still needs; empty once the claim is complete. */
  missing: string[];
}

export class LateSpouseError extends Error {
  constructor(
    message: string,
    readonly status: 404
  ) {
    super(message);
  }
}

/** Stored OCR is free-form JSON: keep only its non-empty strings. */
function readingOf(ocrData: unknown): Reading | null {
  if (!ocrData || typeof ocrData !== 'object') return null;
  const out: Reading = {};
  for (const [k, v] of Object.entries(ocrData)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return Object.keys(out).length ? out : null;
}

/**
 * `compare` is off where the sources word the same fact differently
 * ("South African" / "South Africa"), which would flag every claim.
 */
const FIELDS: {
  key: keyof LateSpouseDetails & string;
  label: string;
  compare: boolean;
}[] = [
  { key: 'lastName', label: 'Surname', compare: true },
  { key: 'firstName', label: 'Given names', compare: true },
  { key: 'birthName', label: 'Surname at birth', compare: true },
  { key: 'formerNames', label: 'Other previous surnames', compare: false },
  { key: 'dateOfBirth', label: 'Date of birth', compare: true },
  { key: 'placeOfBirth', label: 'Place of birth', compare: false },
  { key: 'nationality', label: 'Nationality', compare: false },
  { key: 'gender', label: 'Gender', compare: true },
  { key: 'dateOfDeath', label: 'Date of death', compare: true },
  { key: 'causeOfDeath', label: 'Cause of death', compare: false },
];

const EMPTY: LateSpouseState = {
  packByHand: false,
  applicable: false,
  fields: [],
  causeUnknown: false,
  deathFromAccident: null,
  svNummer: null,
  placeOfDeath: null,
  passportNumber: null,
  marriageCertificateIssueDate: null,
  marriageDate: null,
  documents: [],
  notes: [],
  missing: [],
};

export async function getLateSpouse(claimId: string): Promise<LateSpouseState> {
  const [claim] = await db
    .select({
      claimType: claimsTable.claimType,
      handlingRoute: claimsTable.handlingRoute,
      lateSpouse: claimsTable.lateSpouse,
      marriageCertificateIssueDate: claimsTable.marriageCertificateIssueDate,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new LateSpouseError('Claim not found', 404);
  if (!isSurvivorClaim(claim)) return EMPTY;

  const rows = await db
    .select({
      role: claimDocuments.documentRole,
      documentId: documents.id,
      fileName: documents.fileName,
      fileType: documents.fileType,
      ocrData: documents.ocrData,
    })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(eq(claimDocuments.claimId, claimId))
    .orderBy(desc(claimDocuments.createdAt));
  const latest = (role: SurvivorRole) => rows.find((r) => r.role === role);

  const certificate = readingOf(latest('death_certificate')?.ocrData);
  const passport = readingOf(latest('deceased_passport')?.ocrData);
  const marriage = readingOf(latest('marriage_certificate')?.ocrData);
  const ls = claim.lateSpouse ?? {};

  return {
    packByHand: packByHand(await withSurvivorPack(claim)),
    applicable: true,
    fields: FIELDS.map(({ key, label, compare }) => {
      const confirmed = (ls[key] as string | undefined) || null;
      const a = certificate?.[key] ?? null;
      const b = passport?.[key] ?? null;
      return {
        key,
        label,
        confirmed,
        deathCertificate: a,
        passport: b,
        differs:
          compare &&
          (readingsDiffer(confirmed, a) || readingsDiffer(confirmed, b)),
      };
    }),
    causeUnknown: ls.causeUnknown === true,
    deathFromAccident: ls.deathFromAccident ?? null,
    svNummer: ls.svNummer || null,
    placeOfDeath: certificate?.placeOfDeath ?? null,
    passportNumber: passport?.passportNumber ?? null,
    marriageCertificateIssueDate: claim.marriageCertificateIssueDate ?? null,
    marriageDate: marriage?.marriageDate ?? null,
    documents: SURVIVOR_DOCUMENT_ROLES.flatMap((role) => {
      const d = latest(role);
      return d
        ? [
            {
              role,
              documentId: d.documentId,
              fileName: d.fileName,
              fileType: d.fileType,
            },
          ]
        : [];
    }),
    notes: survivorReviewNotes({
      lateSpouse: ls,
      deathCertificate: certificate,
      deceasedPassport: passport,
    }),
    missing: validateSurvivorIntake(
      claim,
      rows.map((r) => r.role)
    ),
  };
}
