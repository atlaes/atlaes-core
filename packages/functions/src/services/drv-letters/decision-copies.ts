/**
 * Copies of a refund decision the client uploaded, once a decision was
 * published on the claim. Only a copy that is certainly the same letter is
 * closed by itself: the same file, or the same decision date and
 * Aktenzeichen. A client can also have sent a newer, different decision, so
 * every other copy stays in "To review" with a hint, and staff close it as
 * a duplicate or publish it. Nothing is sent, and the upload is not marked
 * as rejected.
 */

import { createHash } from 'crypto';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import {
  lawFirmLetters,
  type LetterExtraction,
} from '../../drizzle/schema/law-firm-letters';
import { StaffTaskSources } from '../staff-tasks/sources';
import { deps } from './filing';

export interface DecisionLetter {
  sha: string | null;
  decisionDate: string | null;
  /** Aktenzeichen read in the letter. */
  az: string[];
  amountEur: number | null;
}

const compact = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();

/** Certain only; anything not known on one side is not the same. Pure. */
export function sameDecision(a: DecisionLetter, b: DecisionLetter): boolean {
  if (a.sha && a.sha === b.sha) return true;
  if (!a.decisionDate || a.decisionDate !== b.decisionDate) return false;
  if (a.amountEur != null && b.amountEur != null && a.amountEur !== b.amountEur)
    return false;
  const known = new Set(b.az.map(compact).filter(Boolean));
  return a.az.some((x) => known.has(compact(x)));
}

type Decision = typeof payoutDecisions.$inferSelect;

const facts = (
  d: Decision,
  sha: string | null,
  read: LetterExtraction | null | undefined
): DecisionLetter => ({
  sha,
  decisionDate: d.decisionDate ?? read?.letterDate ?? null,
  az: read?.az ?? [],
  amountEur: d.refundAmountEur == null ? null : Number(d.refundAmountEur),
});

/** The published decisions of a claim; their file, and what was read in it. */
async function publishedLetters(claimId: string): Promise<DecisionLetter[]> {
  const rows: { d: Decision; s3Key: string | null }[] = await db
    .select({ d: payoutDecisions, s3Key: documents.s3Key })
    .from(payoutDecisions)
    .leftJoin(documents, eq(documents.id, payoutDecisions.documentId))
    .where(
      and(
        eq(payoutDecisions.claimId, claimId),
        isNotNull(payoutDecisions.publishedAt)
      )
    );
  return Promise.all(
    rows.map(async ({ d, s3Key }) => {
      let sha: string | null = null;
      try {
        if (s3Key)
          sha = createHash('sha256')
            .update(Buffer.from(await deps.download(s3Key)))
            .digest('hex');
      } catch (error) {
        logger.warn('Published decision could not be compared', {
          decisionId: d.id,
          ...toErrorMeta(error),
        });
      }
      // The Aktenzeichen is only read in the letter queue.
      const [twin] = sha
        ? await db
            .select({ extracted: lawFirmLetters.extracted })
            .from(lawFirmLetters)
            .where(
              and(
                eq(lawFirmLetters.claimId, claimId),
                eq(lawFirmLetters.fileSha256, sha),
                isNotNull(lawFirmLetters.extracted)
              )
            )
            .limit(1)
        : [];
      return facts(d, sha, twin?.extracted);
    })
  );
}

const openCopy = (claimId?: string) =>
  and(
    claimId ? eq(lawFirmLetters.claimId, claimId) : undefined,
    eq(lawFirmLetters.sourceType, 'payout_decision'),
    eq(lawFirmLetters.nextStepStatus, 'pending'),
    eq(payoutDecisions.source, 'client_upload'),
    isNull(payoutDecisions.publishedAt)
  );

/** Closes the letter and its payout alert; false: somebody was faster. */
async function closeCopy(
  copy: { letterId: string; decisionId: string; claimId: string },
  actorId: string | null,
  how: 'same_letter' | 'staff'
): Promise<boolean> {
  return db.transaction(async (tx: any) => {
    const now = new Date();
    const note =
      how === 'staff'
        ? 'Checked: duplicate of the decision published on the claim'
        : 'Duplicate of the decision published on the claim';
    const [closed] = await tx
      .update(lawFirmLetters)
      .set({
        nextStepStatus: 'done',
        nextStepAction: 'mark_handled',
        handledBy: actorId,
        handledAt: now,
        handledNote: note,
        updatedAt: now,
      })
      .where(
        and(
          eq(lawFirmLetters.id, copy.letterId),
          eq(lawFirmLetters.nextStepStatus, 'pending')
        )
      )
      .returning({ id: lawFirmLetters.id });
    if (!closed) return false;
    await tx
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: now,
        resolvedBy: actorId,
        resolutionNote: note,
      })
      .where(
        and(
          eq(payoutTasks.dedupeKey, `decision_upload:${copy.decisionId}`),
          eq(payoutTasks.status, 'open')
        )
      );
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'decision_copy_closed',
      resource: 'claim',
      resourceId: copy.claimId,
      details: { letterId: copy.letterId, decisionId: copy.decisionId, how },
    });
    await StaffTaskSources.payoutAlertsChanged(tx, copy.claimId);
    return true;
  });
}

/** After a decision was published: the copies that are certainly the same. */
export async function closeCertainCopies(
  claimId: string,
  actorId: string | null
): Promise<void> {
  const copies: { letter: typeof lawFirmLetters.$inferSelect; d: Decision }[] =
    await db
      .select({ letter: lawFirmLetters, d: payoutDecisions })
      .from(lawFirmLetters)
      .innerJoin(
        payoutDecisions,
        eq(payoutDecisions.id, lawFirmLetters.sourceId)
      )
      .where(openCopy(claimId));
  if (!copies.length) return;
  const published = await publishedLetters(claimId);
  for (const { letter, d } of copies) {
    const copy = facts(d, letter.fileSha256, letter.extracted);
    if (published.some((p) => sameDecision(copy, p)))
      await closeCopy(
        { letterId: letter.id, decisionId: d.id, claimId },
        actorId,
        'same_letter'
      );
  }
}

/** Staff compared them: the open copy is the published letter. */
export async function closeAsCopy(
  letterId: string,
  actorId: string
): Promise<'closed' | 'not_open' | 'nothing_published'> {
  const [open] = await db
    .select({
      letterId: lawFirmLetters.id,
      decisionId: payoutDecisions.id,
      claimId: payoutDecisions.claimId,
    })
    .from(lawFirmLetters)
    .innerJoin(payoutDecisions, eq(payoutDecisions.id, lawFirmLetters.sourceId))
    .where(and(eq(lawFirmLetters.id, letterId), openCopy()))
    .limit(1);
  if (!open) return 'not_open';
  if (!(await publishedOn([open.claimId])).size) return 'nothing_published';
  return (await closeCopy(open, actorId, 'staff')) ? 'closed' : 'not_open';
}

/** When the latest decision of each claim was published. */
export async function publishedOn(
  claimIds: string[]
): Promise<Map<string, string>> {
  if (!claimIds.length) return new Map();
  const rows: { claimId: string; at: Date | null }[] = await db
    .select({
      claimId: payoutDecisions.claimId,
      at: payoutDecisions.publishedAt,
    })
    .from(payoutDecisions)
    .where(
      and(
        inArray(payoutDecisions.claimId, claimIds),
        isNotNull(payoutDecisions.publishedAt)
      )
    )
    .orderBy(desc(payoutDecisions.publishedAt));
  const out = new Map<string, string>();
  for (const r of rows)
    if (r.at && !out.has(r.claimId)) out.set(r.claimId, r.at.toISOString());
  return out;
}
