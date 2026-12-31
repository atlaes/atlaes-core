/**
 * What staff have to look at before a surviving-spouse claim is approved
 * (launch task 182): whose insurance number, address and dates the pack
 * prints, and everything the pack warns about. One point of the ATLAES
 * check; it is open again when any of it changes. Also: the certificates
 * the pack cannot go without.
 */
import { createHash } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import {
  claimDocuments,
  resolveCaseType,
  type claimsTable,
} from '../drizzle/schema/claims';
import { documents } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { SURVIVOR_ENCLOSURES } from './drv-pack/survivor-texts';
import { survivorWarnings } from './drv-pack/v0901-survivor';
import { attachmentUsable, drvPackClientFromClaim } from './law-firm-pack';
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
  return {
    key: createHash('sha256').update(text).digest('hex').slice(0, 16),
    text,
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
