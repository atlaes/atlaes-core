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
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { clientLetters } from '../../drizzle/schema/client-updates';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { taskDueDate } from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
} from '../staff-tasks/store';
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
/** Tried for so long; then staff get a task (`openMissedTask`). */
const MISSED_UNTIL_MS = 48 * 3600_000;
/** Given up longer ago than this: history, left to the manager's button. */
const TASK_UNTIL_MS = 96 * 3600_000;

/**
 * Withdrawn: the contract ended, nothing new is started by itself. One
 * recorded as not effective does not count. The manager's button still
 * finds these letters.
 */
async function withoutWithdrawn(all: LetterIntake[]): Promise<LetterIntake[]> {
  if (!all.length) return all;
  const rows: { id: string }[] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(
      and(
        inArray(
          claimsTable.id,
          all.map((l) => l.claimId)
        ),
        or(
          eq(claimsTable.status, 'withdrawn'),
          exists(
            db
              .select({ one: sql`1` })
              .from(contractWithdrawals)
              .where(
                and(
                  eq(contractWithdrawals.claimId, claimsTable.id),
                  isNull(contractWithdrawals.notEffectiveAt)
                )
              )
          )
        )
      )
    );
  const withdrawn = new Set(rows.map((r) => r.id));
  return all.filter((l) => !withdrawn.has(l.claimId));
}

const before = (now: Date, ms: number) => new Date(now.getTime() - ms);

/** Uploads of the last two days that should be in the queue and are not. */
export const missedLetters = async (now: Date): Promise<LetterIntake[]> =>
  (
    await withoutWithdrawn(
      await waiting({
        from: before(now, MISSED_UNTIL_MS),
        to: before(now, MISSED_AFTER_MS),
      })
    )
  ).map((l) => ({ ...l, missed: true }));

const missedKey = (documentId: string) => `letter_missed:${documentId}`;

/** In the queue after all: the task about it is settled. */
const closeMissedTask = (documentId: string) =>
  guarded(db, 'missed letter taken in', { documentId }, async (tx) => {
    await closeForSource(
      tx,
      { dedupeKeys: [missedKey(documentId)] },
      { actorId: null, reason: 'The letter is in the queue now' }
    );
  });

/** Puts one of them in; false: it got in meanwhile. */
export async function takeInMissed(letter: LetterIntake): Promise<boolean> {
  const id = await takeIn(letter);
  if (!id) return false;
  await readLetter(id);
  return true;
}

/** Uploads that were tried for two days and never got in. */
export const givenUpLetters = async (now: Date): Promise<LetterIntake[]> =>
  withoutWithdrawn(
    await waiting({
      from: before(now, TASK_UNTIL_MS),
      to: before(now, MISSED_UNTIL_MS),
    })
  );

/**
 * One task for such an upload, ever; false: there was one. It has no source
 * record, so staff can close it by hand: the file itself may be gone.
 */
export function openMissedTask(
  letter: LetterIntake,
  now: Date
): Promise<boolean> {
  return db.transaction(async (tx: any) => {
    const { owners, targets, closures } =
      await OpsSettingsService.forStaffTasks(tx);
    const created = await insertTask(tx, {
      claimId: letter.claimId,
      type: 'drv_letter',
      title: 'Uploaded DRV letter did not get into the letter queue',
      detail: [
        `File: ${letter.file.name}`,
        'The platform tried for two days. Look at the file on the claim. A manager can try again with “Add the next letters” on the DRV letters page; if the file cannot be opened, ask for it again.',
        'The task closes by itself once the letter is in the queue. Otherwise close it when this is settled.',
      ].join('\n'),
      ownerId: await eligibleOwner(tx, 'drv_letter', owners.drv_letter),
      // From today: nobody could know about it before.
      dueDate: taskDueDate(
        'drv_letter',
        todayBerlin(now),
        closures,
        targets.drv_letter
      ),
      receivedAt: letter.createdAt,
      dedupeKey: missedKey(letter.documentId),
      createdBy: null,
      rule: 'drv_letter_missed',
    });
    return !!created;
  });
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
      await closeMissedTask(letter.documentId);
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
