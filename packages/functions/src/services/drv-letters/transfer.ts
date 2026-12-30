/**
 * Letters clients uploaded before the queue took them (or that did not get
 * in): put into it once, started by a manager. Only what nobody marked as
 * reviewed, with the day it really came in. In portions, as each one is
 * read; sends nothing. Safe to repeat.
 */

import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientLetters } from '../../drizzle/schema/client-updates';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { gprClaims } from './filing';
import {
  decisionWaiting,
  readLetter,
  takeIn,
  type LetterIntake,
} from './intake';

export const TRANSFER_PORTION = 10;

async function waiting(): Promise<LetterIntake[]> {
  const file = {
    documentId: documents.id,
    name: documents.fileName,
    type: documents.fileType,
    size: documents.fileSize,
    s3Key: documents.s3Key,
  };
  const noLetter = (type: string, id: unknown) =>
    sql`not exists (select 1 from ${lawFirmLetters} l where l.source_type = ${type} and l.source_id = ${id})`;
  const [letters, decisions] = await Promise.all([
    db
      .select({ row: clientLetters, file })
      .from(clientLetters)
      .innerJoin(documents, eq(documents.id, clientLetters.documentId))
      .where(
        and(
          isNull(clientLetters.reviewedAt),
          noLetter('client_letter', clientLetters.id)
        )
      )
      .orderBy(asc(clientLetters.createdAt)),
    db
      .select({ row: payoutDecisions, file, owner: claimsTable.userId })
      .from(payoutDecisions)
      .innerJoin(documents, eq(documents.id, payoutDecisions.documentId))
      .innerJoin(claimsTable, eq(claimsTable.id, payoutDecisions.claimId))
      .where(
        and(
          decisionWaiting(),
          ne(claimsTable.status, 'draft'),
          noLetter('payout_decision', payoutDecisions.id)
        )
      )
      .orderBy(asc(payoutDecisions.createdAt)),
  ]);
  type L = (typeof letters)[number];
  type D = (typeof decisions)[number];
  const all: LetterIntake[] = [
    ...letters.map(
      ({ row, file: { documentId, ...f } }: L): LetterIntake => ({
        channel: 'client_letter',
        claimId: row.claimId,
        documentId,
        uploadedBy: row.uploadedBy,
        file: f,
        receivedDate: row.receivedDate,
        note: row.note,
        source: { type: 'client_letter', id: row.id },
        createdAt: row.createdAt ?? undefined,
      })
    ),
    ...decisions.map(
      ({ row, owner, file: { documentId, ...f } }: D): LetterIntake => ({
        channel: 'client_decision',
        claimId: row.claimId,
        documentId,
        uploadedBy: owner,
        file: f,
        source: { type: 'payout_decision', id: row.id },
        createdAt: row.createdAt ?? undefined,
      })
    ),
  ];
  const gpr = await gprClaims(all.map((l) => l.claimId));
  return all.filter((l) => gpr.has(l.claimId));
}

export const lettersToTransfer = async () => (await waiting()).length;

export async function transferLetters(
  actorId: string
): Promise<{ moved: number; failed: number; left: number }> {
  let moved = 0;
  let failed = 0;
  for (const letter of await waiting()) {
    if (moved >= TRANSFER_PORTION) break;
    try {
      const id = await takeIn(letter);
      if (!id) continue;
      moved++;
      await readLetter(id);
    } catch {
      // The file is gone from the storage: the others go on.
      failed++;
    }
  }
  const left = await lettersToTransfer();
  await db.insert(auditLogs).values({
    userId: actorId,
    action: 'drv_letters_transferred',
    resource: 'law_firm_letter',
    details: { moved, failed, left },
  });
  return { moved, failed, left };
}
