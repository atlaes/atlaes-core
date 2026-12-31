/**
 * Decisions, payment files and packs have their own way to the client, with
 * their own checks (handover v1.2 ch. 02). A file that is one of these on
 * the claim is recognised by its content, whatever staff call it.
 */

import { createHash } from 'crypto';
import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { downloadFile, openFile } from '../../utils/s3';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
} from '../../drizzle/schema/claims';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { invoices } from '../../drizzle/schema/payout-queue';
import { documents } from '../../drizzle/schema/shared';
import { submissionPackVersions } from '../../drizzle/schema/submission-packs';
import type { OwnFlow } from './rules';

export const sha256Of = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

type Known = { key: string; is: OwnFlow };

/** Stored files of the same size that must not go out this way. */
async function candidates(claimId: string, size: number): Promise<Known[]> {
  const ofSize = eq(documents.fileSize, size);
  const [claim, roles, decisions, payout, packed, packs, bills] =
    await Promise.all([
      db
        .select({
          pdf: claimsTable.pdfS3Key,
          pack: claimsTable.submissionPackS3Key,
          copy: claimsTable.copyPdfS3Key,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId)),
      db
        .select({ key: documents.s3Key })
        .from(claimDocuments)
        .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentRole, 'drv_refund_decision'),
            ofSize
          )
        ),
      db
        .select({ key: documents.s3Key })
        .from(payoutDecisions)
        .innerJoin(documents, eq(documents.id, payoutDecisions.documentId))
        .where(and(eq(payoutDecisions.claimId, claimId), ofSize)),
      // Payment instructions, proofs, summaries, confirmations.
      db
        .select({ key: documents.s3Key })
        .from(documents)
        .where(
          and(
            ofSize,
            or(
              like(documents.s3Key, `claims/${claimId}/payout/%`),
              and(
                like(documents.s3Key, `claims/${claimId}/%`),
                sql`${documents.documentType} in ('payment_confirmation', 'zahlungserklaerung')`
              )
            )
          )
        ),
      db
        .select({ key: documents.s3Key })
        .from(claimCorrespondence)
        .innerJoin(documents, eq(documents.id, claimCorrespondence.documentId))
        .where(
          and(
            eq(claimCorrespondence.claimId, claimId),
            inArray(claimCorrespondence.direction, ['package_out', 'copy_out']),
            ofSize
          )
        ),
      whenTableExists<{ key: string }[]>(
        () =>
          db
            .select({ key: submissionPackVersions.s3Key })
            .from(submissionPackVersions)
            .where(eq(submissionPackVersions.claimId, claimId)),
        []
      ),
      db
        .select({ key: invoices.pdfS3Key })
        .from(invoices)
        .where(eq(invoices.claimId, claimId)),
    ]);

  // Their size is not in the database: asked from the storage.
  type Stored = { key: string | null; is: OwnFlow };
  const stored: Stored[] = [
    ...packs.map((p): Stored => ({ key: p.key, is: 'pack' })),
    ...[claim[0]?.pdf, claim[0]?.pack, claim[0]?.copy].map(
      (key): Stored => ({ key: key ?? null, is: 'pack' })
    ),
    ...bills.map(
      (b: { key: string | null }): Stored => ({ key: b.key, is: 'payment' })
    ),
  ];
  const unsized = stored.filter((k): k is Known => !!k.key);
  const sized: Known[] = [];
  for (const k of new Map(unsized.map((u) => [u.key, u])).values()) {
    const head = await openFile(k.key, { headersOnly: true });
    if (head?.size === size) sized.push(k);
  }

  type Key = { key: string };
  return [
    ...[...roles, ...decisions].map(
      (r: Key): Known => ({ key: r.key, is: 'decision' })
    ),
    ...payout.map((r: Key): Known => ({ key: r.key, is: 'payment' })),
    ...packed.map((r: Key): Known => ({ key: r.key, is: 'pack' })),
    ...sized,
  ];
}

/** The letter of this claim with this content, unless it is an ordinary one. */
async function letterOf(
  claimId: string,
  sha256: string
): Promise<OwnFlow | null> {
  const rows: { type: string | null; step: string | null; status: string }[] =
    await db
      .select({
        type: lawFirmLetters.letterType,
        step: lawFirmLetters.nextStepAction,
        status: lawFirmLetters.status,
      })
      .from(lawFirmLetters)
      .where(
        and(
          or(
            eq(lawFirmLetters.claimId, claimId),
            eq(lawFirmLetters.knownClaimId, claimId)
          ),
          eq(lawFirmLetters.fileSha256, sha256)
        )
      );
  if (
    rows.some(
      (l) =>
        l.type === 'refund_decision' ||
        l.type === 'rejection' ||
        l.step === 'record_decision'
    )
  )
    return 'decision';
  return rows.some((l) => l.status === 'needs_review') ? 'letter' : null;
}

/** What this content is on the claim, when it has its own flow; else null. */
export async function ownFlowOf(
  claimId: string,
  file: { size: number; sha256: string }
): Promise<OwnFlow | null> {
  const letter = await letterOf(claimId, file.sha256);
  if (letter) return letter;
  for (const k of await candidates(claimId, file.size))
    if (sha256Of(await downloadFile(k.key)) === file.sha256) return k.is;
  return null;
}
