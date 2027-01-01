/**
 * The way into the DRV letter queue for letters that come with a case
 * (handover v1.2 ch. 05 "One DRV letters queue"): uploaded by the client in
 * the account, by the firm on a case, or by staff who got it by e-mail. The
 * firm's bulk upload has its own (LawFirmLettersService.upload).
 *
 * The letter is stored first and read afterwards: it waits under "Needs
 * matching" from the first moment, and stays there when reading fails.
 * GPR cases only. A letter keeps one row, whatever happens to it.
 */

import { createHash, randomUUID } from 'crypto';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { deleteFile, uploadFile } from '../../utils/s3';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import {
  lawFirmLetters,
  type LetterChannel,
  type LetterSourceType,
} from '../../drizzle/schema/law-firm-letters';
import { letterFacts } from '../../drizzle/schema/letter-texts';
import { whenTableExists } from '../../utils/missing-table';
import { StaffTaskSources } from '../staff-tasks/sources';
import { syncRejectionOfLetter } from '../drv-rejections/tasks';
import {
  classifyLetter,
  extractLetterFields,
  matchLetter,
} from '../law-firm-letters/extract';
import { checkKnownCase } from './known-case';
import { joinOcrPages } from '../drv-refund-decision-extraction';
import { closeCertainCopies } from './decision-copies';
import { syncOriginalTask } from './original-check';
import {
  countReading,
  expectText,
  startTranslation,
  storeText,
} from './translation';
import {
  CASE_COLUMNS,
  deps,
  fileToCase,
  gprClaims,
  letterCandidates,
  OCR_TEXT_MAX,
  type LetterRow,
} from './filing';

export interface LetterIntake {
  channel: Exclude<LetterChannel, 'firm_bulk'>;
  /** The case it was handed in for. */
  claimId: string;
  documentId: string;
  uploadedBy: string | null;
  file: { name: string; type: string; size: number; s3Key: string };
  /** The bytes, when at hand; else they are read from the storage. */
  bytes?: Buffer;
  lawFirmId?: string | null;
  receivedDate?: string | null;
  note?: string | null;
  emailFrom?: string | null;
  /** The record it was made from: taken in once. */
  source?: { type: LetterSourceType; id: string };
  /** The firm's upload on a case: its correspondence entry. */
  correspondenceId?: string | null;
  /** Transfer of older letters: when it really came in. */
  createdAt?: Date;
  /** Did not get in when it came: worked like any new letter. */
  missed?: boolean;
  /** Refuse the same file, by this way, for this case (AlreadyTaken). */
  oncePerFile?: boolean;
}

class AlreadyTaken extends Error {
  constructor(readonly letterId: string) {
    super('This file is in the queue already');
  }
}

/** A letter of this very file, handed in the same way for the same case. */
async function sameUpload(
  exec: any,
  input: Pick<LetterIntake, 'channel' | 'claimId'>,
  sha: string
): Promise<string | null> {
  const [same] = await exec
    .select({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .where(
      and(
        eq(lawFirmLetters.channel, input.channel),
        eq(lawFirmLetters.fileSha256, sha),
        ne(lawFirmLetters.status, 'dismissed'),
        or(
          eq(lawFirmLetters.knownClaimId, input.claimId),
          eq(lawFirmLetters.claimId, input.claimId)
        )
      )
    )
    .limit(1);
  return same?.id ?? null;
}

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

/**
 * Puts a stored file into the queue, not read yet. Null when the claim is
 * not a GPR claim, or the record has its letter already.
 */
export async function takeIn(input: LetterIntake): Promise<string | null> {
  if (!(await gprClaims([input.claimId])).size) return null;
  const bytes = input.bytes ?? (await deps.download(input.file.s3Key));
  // The decision is checked and published on the claim, not matched here.
  const decision = input.channel === 'client_decision';
  const sha = sha256(Buffer.from(bytes));
  return db.transaction(async (tx: any) => {
    if (input.oncePerFile) {
      // Two clicks at once: the second waits here and finds the first.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`drv_letter:${input.claimId}:${sha}`}, 0))`
      );
      const same = await sameUpload(tx, input, sha);
      if (same) throw new AlreadyTaken(same);
    }
    const [row] = await tx
      .insert(lawFirmLetters)
      .values({
        channel: input.channel,
        lawFirmId: input.lawFirmId ?? null,
        uploadedBy: input.uploadedBy,
        documentId: input.documentId,
        fileName: (input.file.name || 'letter').slice(0, 255),
        fileType: input.file.type,
        fileSize: input.file.size,
        fileSha256: sha,
        s3Key: input.file.s3Key,
        receivedDate: input.receivedDate ?? null,
        intakeNote: input.note?.trim() || null,
        emailFrom: input.emailFrom?.trim() || null,
        sourceType: input.source?.type ?? null,
        sourceId: input.source?.id ?? null,
        knownClaimId: input.claimId,
        correspondenceId: input.correspondenceId ?? null,
        ocrStatus: 'waiting',
        letterType: decision ? 'refund_decision' : 'other',
        status: decision ? 'matched' : 'needs_review',
        claimId: decision ? input.claimId : null,
        matchMethod: decision ? 'known_case' : null,
        matchReason: decision ? 'known_case' : 'known_case_unconfirmed',
        nextStepStatus: decision ? 'pending' : null,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: lawFirmLetters.id });
    if (!row) return null;
    await tx.insert(auditLogs).values({
      userId: input.uploadedBy,
      action: 'drv_letter_received',
      resource: 'law_firm_letter',
      resourceId: row.id,
      details: {
        channel: input.channel,
        claimId: input.claimId,
        source: input.source ?? null,
        receivedDate: input.receivedDate ?? null,
        emailFrom: input.emailFrom?.trim() || null,
      },
    });
    // Older letters (the transfer) are worked as they always were.
    if (!input.createdAt || input.missed) await expectText(tx, row.id);
    await StaffTaskSources.letterReceived(tx, row.id);
    return row.id as string;
  });
}

/** A person confirmed or corrected the kind of this letter. */
const kindDecided = async (tx: any, letterId: string): Promise<boolean> =>
  (
    await whenTableExists<{ id: string }[]>(
      // In a savepoint: before migration 0100 the reading goes on.
      () =>
        tx.transaction((t: any) =>
          t
            .select({ id: letterFacts.id })
            .from(letterFacts)
            .where(
              and(
                eq(letterFacts.letterId, letterId),
                eq(letterFacts.field, 'kind')
              )
            )
            .limit(1)
        ),
      []
    )
  ).length > 0;

/**
 * Reads the letter and matches it, or tries that again (`actorId`: the
 * staff member who asked). Only a letter still under "Needs matching"
 * changes: whatever staff did meanwhile stays, and so does the kind a
 * person confirmed. A new reading is only shown beside it (./facts.ts).
 */
export async function readLetter(
  letterId: string,
  opts: {
    actorId?: string | null;
    bytes?: Buffer;
    /** The caller counted this try already. */
    counted?: boolean;
  } = {}
): Promise<void> {
  const [letter]: LetterRow[] = await db
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letterId))
    .limit(1);
  if (!letter) return;
  if (!opts.counted) await countReading(letterId);

  let text: string | null = null;
  let pages: string[] | null = null;
  let ocrError: string | null = null;
  try {
    const buf = opts.bytes ?? Buffer.from(await deps.download(letter.s3Key));
    pages = [
      await deps.ocr({
        buf,
        name: letter.fileName,
        type: letter.fileType,
      }),
    ].flat();
    text = joinOcrPages(pages) || null;
  } catch (error) {
    ocrError = error instanceof Error ? error.message : String(error);
    logger.warn('DRV letter not read', { letterId, ocrError });
  }
  const fields = text ? extractLetterFields(text) : null;
  const candidates = text ? await letterCandidates(letter.lawFirmId) : [];
  const known = letter.knownClaimId;
  const match =
    !text || !fields
      ? null
      : known
        ? checkKnownCase(text, fields, known, candidates)
        : matchLetter(text, fields, candidates);
  const claimId = !match
    ? null
    : 'ok' in match
      ? match.ok
        ? known
        : null
      : match.claimId;

  await db.transaction(async (tx: any) => {
    const [now]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .for('update');
    if (!now) return;
    // A failed second try keeps the text of the first.
    const read = text
      ? {
          ocrStatus: 'done',
          ocrError: null,
          ocrText: text.slice(0, OCR_TEXT_MAX),
          extracted: fields,
        }
      : now.ocrStatus === 'done'
        ? { ocrError }
        : { ocrStatus: 'failed', ocrError };
    const decision = now.channel === 'client_decision';
    const waiting = now.status === 'needs_review' && !now.claimId && !decision;
    const letterType =
      text && !(await kindDecided(tx, letterId))
        ? classifyLetter(text)
        : now.letterType;
    const [row]: LetterRow[] = await tx
      .update(lawFirmLetters)
      .set({
        ...read,
        ...(waiting && text ? { letterType } : {}),
        // On a client's decision only a warning: the check is on the claim.
        ...((waiting || decision) && match
          ? {
              matchReason: match.reason,
              candidateClaimIds: match.candidates.length
                ? match.candidates
                : null,
            }
          : waiting && now.ocrStatus !== 'done'
            ? { matchReason: 'ocr_failed' as const }
            : {}),
        ...(waiting && claimId
          ? {
              status: 'matched' as const,
              matchMethod: match!.method,
              claimId,
              nextStepStatus: 'pending',
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(lawFirmLetters.id, letterId))
      .returning();
    if (waiting && claimId) {
      const [claim] = await tx
        .select(CASE_COLUMNS)
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);
      const correspondenceId = await fileToCase(
        tx,
        row,
        claim,
        {
          userId: opts.actorId ?? null,
          role: opts.actorId ? 'admin' : 'system',
        },
        match!.method!
      );
      await tx
        .update(lawFirmLetters)
        .set({ correspondenceId })
        .where(eq(lawFirmLetters.id, letterId));
    }
    if (opts.actorId)
      await tx.insert(auditLogs).values({
        userId: opts.actorId,
        action: 'drv_letter_read_again',
        resource: 'law_firm_letter',
        resourceId: letterId,
        details: { read: !!text, ocrError, claimId },
      });
    await storeText(tx, letterId, text ? pages : null);
    if (waiting)
      await StaffTaskSources.letterChanged(tx, letterId, {
        actorId: opts.actorId ?? null,
        reason: claimId ? 'Matched to a claim' : 'Read, not matched',
      });
    else {
      await syncOriginalTask(tx, letterId, {
        actorId: opts.actorId ?? null,
        reason: 'Read',
      });
      // The client's copy is worked under Payout; its wording still counts.
      await syncRejectionOfLetter(tx, letterId);
    }
  });
  startTranslation(letterId);
}

const reading = new Set<Promise<void>>();

/**
 * Hook of the client's and the firm's uploads: never fails and does not
 * make them wait for the reading. What does not get in is found again by
 * the transfer (./transfer.ts), for every channel that uses this.
 */
export async function letterArrived(input: LetterIntake): Promise<void> {
  try {
    const letterId = await takeIn(input);
    if (!letterId) return;
    const run: Promise<void> = readLetter(letterId, { bytes: input.bytes })
      .catch((error: unknown) =>
        logger.error('DRV letter: reading failed', {
          letterId,
          ...toErrorMeta(error),
        })
      )
      .finally(() => reading.delete(run));
    reading.add(run);
  } catch (error) {
    logger.error('DRV letter not taken into the queue', {
      channel: input.channel,
      source: input.source,
      ...toErrorMeta(error),
    });
  }
}

/** For tests: the readings started by letterArrived are over. */
export const readingDone = async () => {
  await Promise.all([...reading]);
};

export interface StaffUpload {
  claimId: string;
  file: File;
  /** The day the e-mail arrived. */
  receivedDate: string;
  emailFrom: string;
  note?: string | null;
}

/**
 * "Upload DRV letter" on the claim (ch. 05): a letter staff received by
 * e-mail. The same file by the same way on the same case is not taken
 * twice; the same letter by another way is for staff to sort out.
 */
export async function uploadForStaff(
  input: StaffUpload,
  actorId: string
): Promise<{ letterId: string; duplicate: boolean }> {
  const buf = Buffer.from(await input.file.arrayBuffer());
  const way = { channel: 'staff_email' as const, claimId: input.claimId };
  const duplicate = async (letterId: string) => {
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'drv_letter_duplicate',
      resource: 'law_firm_letter',
      resourceId: letterId,
      details: { claimId: input.claimId, fileName: input.file.name },
    });
    return { letterId, duplicate: true };
  };
  const same = await sameUpload(db, way, sha256(buf));
  if (same) return duplicate(same);
  const name = (input.file.name || 'letter').slice(0, 255);
  const ext = name.split('.').pop()?.toLowerCase() || 'bin';
  const s3Key = `claims/${input.claimId}/drv-letters/${randomUUID()}.${ext}`;
  await uploadFile(s3Key, buf, input.file.type);
  // The document belongs to the uploader: it is not in the client's account.
  const [doc] = await db
    .insert(documents)
    .values({
      userId: actorId,
      fileName: name,
      fileType: input.file.type,
      fileSize: input.file.size,
      s3Key,
      documentType: 'drv_letter',
      status: 'completed',
    })
    .returning({ id: documents.id });
  let letterId: string | null;
  try {
    letterId = await takeIn({
      ...way,
      oncePerFile: true,
      documentId: doc.id,
      uploadedBy: actorId,
      file: { name, type: input.file.type, size: input.file.size, s3Key },
      bytes: buf,
      receivedDate: input.receivedDate,
      emailFrom: input.emailFrom,
      note: input.note,
    });
  } catch (error) {
    if (!(error instanceof AlreadyTaken)) throw error;
    // The other click was faster: its file stays, this copy goes.
    await db.delete(documents).where(eq(documents.id, doc.id));
    await deleteFile(s3Key).catch(() => undefined);
    return duplicate(error.letterId);
  }
  if (!letterId) throw new Error('The letter was not taken into the queue');
  await readLetter(letterId, { bytes: buf });
  return { letterId, duplicate: false };
}

/** Unpublished and not rejected: still to be checked on the claim. */
export const decisionWaiting = () =>
  and(
    eq(payoutDecisions.source, 'client_upload'),
    isNull(payoutDecisions.publishedAt)
  );

/**
 * After a client's decision was published or rejected on the claim: its
 * letter is handled. One piece of work, one place to do it. Copies of a
 * decision that was published another way: ./decision-copies.ts.
 */
export async function decisionLettersSettled(
  claimId: string,
  actorId: string | null
): Promise<void> {
  const rows: { id: string; published: Date | null }[] = await db
    .select({
      id: lawFirmLetters.id,
      published: payoutDecisions.publishedAt,
    })
    .from(lawFirmLetters)
    .innerJoin(payoutDecisions, eq(payoutDecisions.id, lawFirmLetters.sourceId))
    .where(
      and(
        eq(lawFirmLetters.claimId, claimId),
        eq(lawFirmLetters.sourceType, 'payout_decision'),
        eq(lawFirmLetters.nextStepStatus, 'pending'),
        sql`not (${decisionWaiting()})`
      )
    );
  for (const { id, published } of rows)
    await db
      .update(lawFirmLetters)
      .set({
        nextStepStatus: 'done',
        nextStepAction: published ? 'record_decision' : 'mark_handled',
        handledBy: actorId,
        handledAt: new Date(),
        handledNote: published
          ? 'Verified and published on the claim'
          : 'Upload rejected on the claim',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(lawFirmLetters.id, id),
          eq(lawFirmLetters.nextStepStatus, 'pending')
        )
      );
  await closeCertainCopies(claimId, actorId);
}

/** The client uploaded a copy of the decision (payout step). */
export async function decisionArrived(
  decisionId: string,
  userId: string
): Promise<void> {
  try {
    const [d] = await db
      .select({ claimId: payoutDecisions.claimId, doc: documents })
      .from(payoutDecisions)
      .innerJoin(documents, eq(documents.id, payoutDecisions.documentId))
      .where(eq(payoutDecisions.id, decisionId))
      .limit(1);
    if (!d) return;
    await letterArrived({
      channel: 'client_decision',
      claimId: d.claimId,
      documentId: d.doc.id,
      uploadedBy: userId,
      file: {
        name: d.doc.fileName,
        type: d.doc.fileType,
        size: d.doc.fileSize,
        s3Key: d.doc.s3Key,
      },
      source: { type: 'payout_decision', id: decisionId },
    });
  } catch (error) {
    logger.error('Client decision not taken into the queue', {
      decisionId,
      ...toErrorMeta(error),
    });
  }
}
