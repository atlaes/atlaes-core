/**
 * The certificates and the late spouse's passport of a survivor pack
 * (launch task 182), as PDF from the client's uploads.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { claimDocuments } from '../drizzle/schema/claims';
import { documents } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { downloadFile } from '../utils/s3';
import { logger } from '../utils/logger';
import type { PackAttachment } from './drv-pack/pack';
import { SURVIVOR_ENCLOSURES } from './drv-pack/survivor-texts';
import { attachmentAsPdf, attachmentUsable, joinPdfs } from './law-firm-pack';

interface File {
  s3Key: string;
  fileType: string;
}

export const survivorEnclosureLabels = (
  has: (role: string) => boolean
): string[] =>
  SURVIVOR_ENCLOSURES.filter((e) => has(e.role)).map((e) => e.label);

/** `missing`: not on file, or not readable. */
export async function loadSurvivorEnclosures(files: {
  all(role: string): File[];
}): Promise<{ documents: PackAttachment[]; missing: string[] }> {
  const documents: PackAttachment[] = [];
  const missing: string[] = [];
  for (const { role, label, en } of SURVIVOR_ENCLOSURES) {
    const parts: Uint8Array[] = [];
    let readable = true;
    for (const file of files.all(role)) {
      try {
        const pdf = await attachmentAsPdf(
          new Uint8Array(await downloadFile(file.s3Key)),
          file.fileType
        );
        if (pdf) parts.push(pdf);
        else readable = false;
      } catch (error) {
        readable = false;
        logger.warn('Survivor pack enclosure unavailable', {
          role,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const pdf = await joinPdfs(parts);
    if (pdf && readable) documents.push({ label, pdf });
    else missing.push(en);
  }
  return { documents, missing };
}

/** The firm sees it when a download is refused, staff in the preview. */
export const missingEnclosures = (missing: string[]): string =>
  `Invalid download: missing or not readable for the survivor pack: ${missing.join(', ')}`;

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
