/**
 * What every way into the DRV letter queue shares: reading the file, the
 * GPR cases a letter may belong to, and filing it to one of them.
 *
 * OCR and storage reads go through `deps` so tests can replace them.
 */

import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { downloadFile } from '../../utils/s3';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  lawFirmLetters,
  type LetterChannel,
  type LetterMatchMethod,
} from '../../drizzle/schema/law-firm-letters';
import { ocrDocumentPages } from '../drv-refund-decision-extraction';
import { firmClaimScope } from '../law-firm';
import { isSurvivorClaim } from '../survivor-claim';
import {
  LETTER_TYPE_LABELS,
  type LetterCandidate,
} from '../law-firm-letters/extract';

export type LetterRow = typeof lawFirmLetters.$inferSelect;

/** Stored OCR text is for the admin view only; the letter itself is the PDF. */
export const OCR_TEXT_MAX = 20_000;

export const deps = {
  /** One text per page, or one text when the pages are not known. */
  ocr: (file: {
    buf: Buffer;
    name: string;
    type: string;
  }): Promise<string | string[]> =>
    ocrDocumentPages({
      fileBuffer: file.buf,
      fileName: file.name,
      mimeType: file.type,
    }),
  download: (key: string) => downloadFile(key),
};

export const CASE_COLUMNS = {
  claimId: claimsTable.id,
  firstName: claimsTable.firstName,
  lastName: claimsTable.lastName,
  birthName: claimsTable.birthName,
  vsnr: claimsTable.vsnr,
  svNummer: claimsTable.svNummer,
  lawFirmRef: claimsTable.lawFirmRef,
  status: claimsTable.status,
};

export const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** The firm's bulk uploads and its uploads on a case. */
export const fromFirm = (l: Pick<LetterRow, 'channel'>) =>
  l.channel === 'firm_bulk' || l.channel === 'firm_case';

export const CHANNEL_LABELS: Record<LetterChannel, string> = {
  firm_bulk: 'Law firm, letter upload',
  firm_case: 'Law firm, on the case',
  client_letter: 'Client upload',
  client_decision: 'Client upload: refund decision',
  staff_email: 'Received by e-mail',
};

/** The day ATLAES received it; a client's own date is when they got it. */
export const receivedOn = (
  l: Pick<LetterRow, 'channel' | 'receivedDate' | 'createdAt'>
): string =>
  (l.channel === 'staff_email' && l.receivedDate) || dayOf(l.createdAt);

/**
 * The GPR cases a letter may belong to: for a firm's letter its own, never
 * another firm's; never another service's (ATLAES can still file a firm's
 * letter to those by hand).
 */
export async function letterCandidates(
  firmId: string | null
): Promise<LetterCandidate[]> {
  const rows = await db
    .select({
      ...CASE_COLUMNS,
      formerNames: claimsTable.formerNames,
      claimType: claimsTable.claimType,
      lateSpouse: claimsTable.lateSpouse,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(
      and(
        firmId ? firmClaimScope(firmId) : undefined,
        ne(claimsTable.status, 'draft')
      )
    );
  return rows
    .filter((r: (typeof rows)[number]) => resolveCaseType(r) === 'drv_refund')
    .map((r: (typeof rows)[number]) => ({
      ...r,
      // Letters on a survivor claim may name the insured person instead.
      insured: isSurvivorClaim(r) ? (r.lateSpouse ?? null) : null,
    }));
}

/** Which of these claims are GPR claims. */
export async function gprClaims(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({
      id: claimsTable.id,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(inArray(claimsTable.id, ids));
  return new Set(
    rows
      .filter((r: (typeof rows)[number]) => resolveCaseType(r) === 'drv_refund')
      .map((r: (typeof rows)[number]) => r.id)
  );
}

interface FiledBy {
  userId: string | null;
  role: 'law_firm' | 'admin' | 'user' | 'system';
}

/**
 * Files a letter to a case, inside the caller's transaction: case event and
 * audit row, and for a firm's letter the correspondence entry. A letter of
 * the client or of staff gets no entry, as the firm would see it there.
 * Returns the id of the entry.
 */
export async function fileToCase(
  tx: any,
  letter: LetterRow,
  claim: { claimId: string; status: string | null },
  by: FiledBy,
  method: LetterMatchMethod
): Promise<string | null> {
  // The firm uploaded it on this very case: entry and event are there.
  const own =
    letter.channel === 'firm_case' && letter.knownClaimId === claim.claimId;
  let correspondenceId = own ? letter.correspondenceId : null;
  if (!correspondenceId && fromFirm(letter)) {
    const [corr] = await tx
      .insert(claimCorrespondence)
      .values({
        claimId: claim.claimId,
        documentId: letter.documentId,
        direction: 'provider_in',
        source: 'return_channel',
        lawFirmId: letter.lawFirmId,
        uploadedBy: letter.uploadedBy,
        receivedDate: letter.receivedDate ?? dayOf(letter.createdAt),
        note: `${LETTER_TYPE_LABELS[letter.letterType]} · return channel`,
      })
      .returning({ id: claimCorrespondence.id });
    correspondenceId = corr.id as string;
    await tx.insert(claimWorkflowStates).values({
      claimId: claim.claimId,
      state: claim.status ?? 'submitted',
      previousState: claim.status,
      triggeredBy: by.role,
      metadata: {
        type: 'law_firm_event',
        event: 'drv_letter_received',
        letterId: letter.id,
        letterType: letter.letterType,
        letterDate: letter.extracted?.letterDate ?? null,
        fileName: letter.fileName,
        correspondenceId,
        matchMethod: method,
        firmId: letter.lawFirmId,
        userId: by.userId,
      },
    });
  } else if (!fromFirm(letter)) {
    await tx.insert(claimWorkflowStates).values({
      claimId: claim.claimId,
      state: claim.status ?? 'submitted',
      previousState: claim.status,
      triggeredBy: by.role,
      metadata: {
        type: 'admin_note',
        note: `DRV letter received (${CHANNEL_LABELS[letter.channel]}): ${letter.fileName}`,
        letterId: letter.id,
        adminId: by.role === 'admin' ? by.userId : null,
      },
    });
  }
  await tx.insert(auditLogs).values({
    userId: by.userId,
    action: 'drv_letter_filed',
    resource: 'claim',
    resourceId: claim.claimId,
    details: {
      letterId: letter.id,
      correspondenceId,
      matchMethod: method,
      letterType: letter.letterType,
    },
  });
  return correspondenceId;
}

/** Takes a wrongly filed letter off a case, with a note there. */
export async function takeOffCase(
  tx: any,
  letter: LetterRow,
  claimId: string,
  actorId: string
): Promise<void> {
  if (letter.correspondenceId)
    await tx
      .delete(claimCorrespondence)
      .where(eq(claimCorrespondence.id, letter.correspondenceId));
  const [prev] = await tx
    .select({ status: claimsTable.status })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!prev) return;
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state: prev.status,
    previousState: prev.status,
    triggeredBy: 'admin',
    metadata: {
      type: 'admin_note',
      note: `DRV letter ${letter.fileName} moved to another case by ATLAES (wrong match).`,
      letterId: letter.id,
      adminId: actorId,
    },
  });
}
