/**
 * What staff have to look at before a surviving-spouse claim is approved
 * (launch task 182): whose insurance number, address and dates the pack
 * prints, and everything the pack warns about. One point of the ATLAES
 * check; it is open again when any of it changes. Also: the certificates
 * the pack cannot go without.
 */
import { createHash } from 'crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { documents } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { endedState } from './claim-ended';
import { SURVIVOR_ENCLOSURES } from './drv-pack/survivor-texts';
import { survivorWarnings } from './drv-pack/v0901-survivor';
import { attachmentUsable, drvPackClientFromClaim } from './law-firm-pack';
import {
  compactNumber,
  readingsDiffer,
  SURVIVOR_CLAIM_TYPE,
  type LateSpouseDetails,
} from './survivor-claim';
import { withSurvivorPack } from './survivor-pack';

type ClaimRow = typeof claimsTable.$inferSelect;

export interface SurvivorPackNote {
  /** Names what the point says; another one opens the point again. */
  key: string;
  text: string;
  /** Something is missing: it cannot be "in order" yet. */
  incomplete: boolean;
}

/** The same font as in the form; it only measures. */
let font: Promise<PDFFont> | undefined;
const helvetica = () =>
  (font ??= PDFDocument.create().then((d) =>
    d.embedStandardFont(StandardFonts.Helvetica)
  ));

const samePerson = (a: LateSpouseDetails, b: LateSpouseDetails): boolean => {
  const number = compactNumber(a.svNummer);
  if (number && number === compactNumber(b.svNummer)) return true;
  return (
    ['firstName', 'lastName', 'dateOfBirth', 'dateOfDeath'] as const
  ).every((k) => a[k] && b[k] && !readingsDiffer(a[k], b[k]));
};

/** Clients of other open claims that name the same late spouse. */
async function othersWithSameSpouse(
  row: ClaimRow,
  exec: any
): Promise<string[]> {
  const mine = row.lateSpouse;
  if (!mine) return [];
  const rows: Pick<ClaimRow, 'id' | 'firstName' | 'lastName' | 'lateSpouse'>[] =
    await exec
      .select({
        id: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        lateSpouse: claimsTable.lateSpouse,
      })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.claimType, SURVIVOR_CLAIM_TYPE),
          ne(claimsTable.id, row.id),
          inArray(claimsTable.status, ['submitted', 'processing']),
          sql`${endedState} is null`
        )
      );
  return rows
    .filter((r) => r.lateSpouse && samePerson(mine, r.lateSpouse))
    .map(
      (r) =>
        `${[r.firstName, r.lastName].filter(Boolean).join(' ') || 'no name'} (${r.id.slice(0, 8)})`
    );
}

/** Null: no survivor pack is built here for this claim. */
export async function survivorPackNote(
  row: ClaimRow,
  exec: any = db
): Promise<SurvivorPackNote | null> {
  if (row.claimType !== 'surviving_spouse') return null;
  if (resolveCaseType(row) !== 'drv_refund') return null;
  const claim = await withSurvivorPack<ClaimRow>(row, exec);
  if (!claim.survivorPack) return null;
  const { client, missing } = drvPackClientFromClaim(claim);
  const address = [
    claim.germanStreet,
    [claim.germanPostalCode, claim.germanCity].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');
  const values = [
    `insurance number ${claim.vsnr ?? '(empty)'}`,
    `last German address ${address || '(empty)'}`,
    `left Germany on ${claim.moveOutDate ?? '(empty)'}`,
  ].join('; ');
  const warnings = client?.survivor
    ? survivorWarnings(client.survivor, await helvetica())
    : [];
  const text = [
    `The survivor pack prints these as the late spouse’s: ${values}. Compare them with the papers: none of them may be the client’s own.`,
    missing.length ? `Missing for the pack: ${missing.join(', ')}.` : null,
    warnings.length ? `Also check: ${warnings.join(' ')}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const others = await othersWithSameSpouse(claim, exec);
  return {
    // Without the other claims: one that comes or goes later must not take
    // back an approval.
    key: createHash('sha256').update(text).digest('hex').slice(0, 16),
    text: others.length
      ? `${text} Another open claim names the same late spouse: ${others.join(', ')}. Check whether both can apply.`
      : text,
    incomplete: missing.length > 0,
  };
}

/** Enclosures of which the claim has no file that can be printed. */
export async function enclosuresNotOnFile(
  claimId: string,
  exec: any = db
): Promise<string[]> {
  const rows: { role: string; fileType: string }[] = await exec
    .select({
      role: claimDocuments.documentRole,
      fileType: documents.fileType,
    })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        inArray(
          claimDocuments.documentRole,
          SURVIVOR_ENCLOSURES.map((e) => e.role)
        )
      )
    );
  return SURVIVOR_ENCLOSURES.filter(
    (e) => !rows.some((r) => r.role === e.role && attachmentUsable(r.fileType))
  ).map((e) => e.en);
}
