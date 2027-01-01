/**
 * "We've received your original documents" (launch handover ch. 04): once
 * per request for originals, after the firm's first receipt of both that
 * follows it. A replacement nobody asked the client for brings no second
 * one; a new request that was really sent does (`askClient`). Off until a
 * manager sets a start date; receipts recorded before that day are never
 * mailed, and none goes out while an original is reported or out of date.
 * Taken in the database before it goes out; a failed one is tried
 * again by the daily run without a new receipt, one that stopped in between
 * is not, because that mail may have left: staff get a task to look.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  paperOriginalEvents,
  paperOriginals,
} from '../../drizzle/schema/paper-originals';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { addFirmTask } from '../firm-task';
import { sendGprMail } from '../client-mails/gpr-mail';
import { updatesHeld } from '../client-updates/withdrawal-hold';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { isContactPaused } from '../payout-flow/readiness';
import { originalsOf } from './state';
import { PAPER_ORIGINALS_COPY_VERSION, receiptMail } from './copy';

export const RECEIPT_MAILS_PER_RUN = 50;

const untaken = or(
  isNull(paperOriginals.receiptMailStatus),
  eq(paperOriginals.receiptMailStatus, 'failed')
);

/**
 * When both were here for the latest request. `completedAt` stays the first
 * time ever; after a later request the newest receipt counts.
 */
const completedForRequest = sql`case when ${paperOriginals.askedAt} > ${paperOriginals.completedAt} then greatest(${paperOriginals.poaRecordedAt}, ${paperOriginals.paymentRecordedAt}) else ${paperOriginals.completedAt} end`;

const STUCK_AFTER_MS = 60 * 60 * 1000;

/** Taken for sending an hour ago and no result: it may have left or not. */
export const mailStuck = (
  row: Pick<
    typeof paperOriginals.$inferSelect,
    'receiptMailStatus' | 'receiptMailTakenAt'
  >,
  now: Date
): boolean =>
  row.receiptMailStatus === 'sending' &&
  (!row.receiptMailTakenAt ||
    now.getTime() - row.receiptMailTakenAt.getTime() >= STUCK_AFTER_MS);

/** Daily: one staff task for each of them. */
export async function openStuckMailTasks(now = new Date()): Promise<number> {
  const rows = await db
    .select()
    .from(paperOriginals)
    .where(eq(paperOriginals.receiptMailStatus, 'sending'));
  const stuck = rows.filter((r: (typeof rows)[number]) => mailStuck(r, now));
  for (const { claimId } of stuck)
    await addFirmTask(db, {
      claimId,
      title: 'Check whether the client got the postal receipt e-mail',
      detail:
        'The e-mail "We’ve received your original documents" stopped while it was being sent. It is not sent again by itself, because it may have left. Check the sent mail; if it did not leave, tell the client that both originals are here.',
      key: `paper_originals_receipt_mail:${claimId}`,
      actorId: null,
      rule: 'paper_originals_receipt_mail',
    });
  return stuck.length;
}

/** Null: not due now. Never throws. */
export async function sendReceiptMail(
  claimId: string,
  now = new Date()
): Promise<'sent' | 'failed' | null> {
  try {
    const { receiptMailFrom } = await OpsSettingsService.paperOriginals();
    if (!receiptMailFrom || todayBerlin(now) < receiptMailFrom) return null;
    const [row] = await db
      .select({
        completedAt: completedForRequest.mapWith(paperOriginals.completedAt),
        claim: claimsTable,
        email: users.email,
        deletedAt: users.deletedAt,
      })
      .from(paperOriginals)
      .innerJoin(claimsTable, eq(claimsTable.id, paperOriginals.claimId))
      .innerJoin(users, eq(users.id, claimsTable.userId))
      .where(and(eq(paperOriginals.claimId, claimId), untaken))
      .limit(1);
    if (
      !row?.completedAt ||
      todayBerlin(row.completedAt) < receiptMailFrom ||
      !['submitted', 'processing'].includes(row.claim.status ?? '') ||
      // Posted already: "we'll let you know when it has been sent" is late.
      row.claim.lawFirmSubmittedAt ||
      row.deletedAt ||
      !row.email ||
      isContactPaused(row.claim, todayBerlin(now)) ||
      (await hasPrivacyStop({
        userId: row.claim.userId,
        claimId,
        email: row.email,
      }))
    )
      return null;
    const taken = await db.transaction(async (tx: any) => {
      // A report of the firm waits for this lock, or is seen here.
      const [claim] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      const view = (await originalsOf([claim], tx)).get(claimId);
      if (!view?.needed || view.state !== 'received') return false;
      // The client withdrew, and that is undecided: the daily run sends it
      // once the withdrawal is recorded as not effective.
      if (await updatesHeld(claimId, tx)) return false;
      const rows = await tx
        .update(paperOriginals)
        .set({
          receiptMailStatus: 'sending',
          receiptMailTakenAt: now,
          receiptMailAttempts: sql`${paperOriginals.receiptMailAttempts} + 1`,
        })
        .where(and(eq(paperOriginals.claimId, claimId), untaken))
        .returning({ id: paperOriginals.claimId });
      return rows.length > 0;
    });
    if (!taken) return null;
    const ok = await sendGprMail(
      row.email,
      receiptMail(row.claim.firstName)
    ).catch(() => false);
    if (!ok) {
      await db
        .update(paperOriginals)
        .set({ receiptMailStatus: 'failed' })
        .where(eq(paperOriginals.claimId, claimId));
      return 'failed';
    }
    await db.transaction(async (tx: any) => {
      await tx
        .update(paperOriginals)
        .set({ receiptMailStatus: 'sent', receiptMailSentAt: now })
        .where(eq(paperOriginals.claimId, claimId));
      await tx
        .insert(paperOriginalEvents)
        .values({ claimId, event: 'receipt_mail' });
      await tx.insert(auditLogs).values({
        userId: null,
        action: 'paper_originals_receipt_mail',
        resource: 'claim',
        resourceId: claimId,
        details: { version: PAPER_ORIGINALS_COPY_VERSION },
      });
    });
    return 'sent';
  } catch (error) {
    logger.error('Postal receipt e-mail failed', {
      claimId,
      ...toErrorMeta(error),
    });
    return 'failed';
  }
}

/** Daily: what is due and not sent yet, failed ones included. */
export async function sendDueReceiptMails(
  now = new Date()
): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const { receiptMailFrom } = await OpsSettingsService.paperOriginals();
  if (!receiptMailFrom) return result;
  const rows = await whenTableExists(
    () =>
      db
        .select({ claimId: paperOriginals.claimId })
        .from(paperOriginals)
        .innerJoin(claimsTable, eq(claimsTable.id, paperOriginals.claimId))
        .where(
          and(
            eq(paperOriginals.needed, true),
            // Not while the firm waits for a new one.
            eq(paperOriginals.poaState, 'received'),
            eq(paperOriginals.paymentState, 'received'),
            untaken,
            isNull(claimsTable.lawFirmSubmittedAt),
            inArray(claimsTable.status, ['submitted', 'processing']),
            // A day of margin for the time zone; the check above decides.
            sql`${completedForRequest} >= ${receiptMailFrom}::date - 1`
          )
        )
        // New ones first, so that a failing one keeps nobody waiting.
        .orderBy(paperOriginals.receiptMailAttempts, paperOriginals.completedAt)
        .limit(RECEIPT_MAILS_PER_RUN),
    []
  );
  for (const { claimId } of rows) {
    const outcome = await sendReceiptMail(claimId, now);
    if (outcome) result[outcome]++;
  }
  return result;
}
