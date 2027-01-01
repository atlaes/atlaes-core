/**
 * Letters clients uploaded before the queue took them, and letters of every
 * channel that did not get in: put into it once, started by a manager. Only
 * what nobody marked as reviewed, with the day it really came in. In
 * portions, as each one is read; sends nothing. Safe to repeat.
 *
 * What the firm uploaded on a case before there was a queue was worked on
 * the case. It stays there: only entries from the start of the queue on.
 *
 * What came in since the queue started and did not get in by a fault needs
 * no manager: the sweep (./reading-sweep.ts) takes it in by itself.
 */

import {
  and,
  asc,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { claimCorrespondence, claimsTable } from '../../drizzle/schema/claims';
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

/**
 * Written by migration 0079. An hour earlier, as the new version already
 * runs before its migrations do. Without the entry nothing is found.
 */
const sinceQueueStart = sql`${claimCorrespondence.createdAt} >= (
  select min(created_at) - interval '1 hour' from shared.audit_logs
  where action = 'drv_letter_queue_started'
)`;

/** The exact start: what came in before it stays for a manager. */
const since = (column: AnyColumn, window?: { from: Date; to: Date }) =>
  window &&
  and(
    gte(column, window.from),
    lt(column, window.to),
    sql`${column} >= (
      select min(created_at) from shared.audit_logs
      where action = 'drv_letter_queue_started'
    )`
  );

async function waiting(window?: {
  from: Date;
  to: Date;
}): Promise<LetterIntake[]> {
  const file = {
    documentId: documents.id,
    name: documents.fileName,
    type: documents.fileType,
    size: documents.fileSize,
    s3Key: documents.s3Key,
  };
  const noLetter = (type: string, id: unknown) =>
    sql`not exists (select 1 from ${lawFirmLetters} l where l.source_type = ${type} and l.source_id = ${id})`;
  const [letters, decisions, firm] = await Promise.all([
    db
      .select({ row: clientLetters, file })
      .from(clientLetters)
      .innerJoin(documents, eq(documents.id, clientLetters.documentId))
      .where(
        and(
          isNull(clientLetters.reviewedAt),
          since(clientLetters.createdAt, window),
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
          since(payoutDecisions.createdAt, window),
          ne(claimsTable.status, 'draft'),
          noLetter('payout_decision', payoutDecisions.id)
        )
      )
      .orderBy(asc(payoutDecisions.createdAt)),
    db
      .select({ row: claimCorrespondence, file })
      .from(claimCorrespondence)
      .innerJoin(documents, eq(documents.id, claimCorrespondence.documentId))
      .where(
        and(
          eq(claimCorrespondence.direction, 'provider_in'),
          eq(claimCorrespondence.source, 'portal_upload'),
          isNotNull(claimCorrespondence.lawFirmId),
          sinceQueueStart,
          since(claimCorrespondence.createdAt, window),
          noLetter('claim_correspondence', claimCorrespondence.id)
        )
      )
      .orderBy(asc(claimCorrespondence.createdAt)),
  ]);
  type L = (typeof letters)[number];
  type D = (typeof decisions)[number];
  type F = (typeof firm)[number];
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
    ...firm.map(
      ({ row, file: { documentId, ...f } }: F): LetterIntake => ({
        channel: 'firm_case',
        claimId: row.claimId,
        documentId,
        uploadedBy: row.uploadedBy,
        file: f,
        lawFirmId: row.lawFirmId,
        receivedDate: row.receivedDate,
        note: row.note,
        source: { type: 'claim_correspondence', id: row.id },
        correspondenceId: row.id,
        createdAt: row.createdAt ?? undefined,
      })
    ),
  ];
  const gpr = await gprClaims(all.map((l) => l.claimId));
  return all.filter((l) => gpr.has(l.claimId));
}

/** Longer than an upload takes to put its letter into the queue. */
const MISSED_AFTER_MS = 15 * 60_000;
/** After that it is left to a manager ("Add the next letters"). */
const MISSED_UNTIL_MS = 48 * 3600_000;

/** Uploads of the last two days that should be in the queue and are not. */
export const missedLetters = (now: Date): Promise<LetterIntake[]> =>
  waiting({
    from: new Date(now.getTime() - MISSED_UNTIL_MS),
    to: new Date(now.getTime() - MISSED_AFTER_MS),
  }).then((all) => all.map((l) => ({ ...l, missed: true })));

/** Puts one of them in; false: it got in meanwhile. */
export async function takeInMissed(letter: LetterIntake): Promise<boolean> {
  const id = await takeIn(letter);
  if (!id) return false;
  await readLetter(id);
  return true;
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
