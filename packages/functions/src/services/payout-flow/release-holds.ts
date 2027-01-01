/**
 * What a hold on one release means (bank-change.ts and
 * returned-payments.ts place and lift it). Nearly only reading, so the queue, the e-mails and the overview can use it.
 */

import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutTransferReports,
  type PayoutHoldKind,
  type PayoutReleaseHold,
  type PayoutTransferReport,
  type RemovedPayoutLine,
} from '../../drizzle/schema/payout-holds';
import { rematchPending } from './match-hold';
import { isStoppedByAssignment } from './readiness';

/**
 * How far the money of a release is, from what is recorded. 'funded': the
 * conversion provider has all of it and has not paid the client.
 */
export type ExecutionStage = 'nothing_sent' | 'part_sent' | 'funded' | 'sent';

export function executionStage(
  r: { route: string | null; onwardTransferDate: string | null },
  lines: { kind: string; status: string }[]
): ExecutionStage {
  if (r.onwardTransferDate) return 'sent';
  const client = lines.filter((l) => l.kind === 'client');
  const paid = client.filter((l) => l.status === 'paid').length;
  if (!paid) return 'nothing_sent';
  if (paid < client.length) return 'part_sent';
  return r.route === 'B' ? 'funded' : 'sent';
}

/** What staff do next about a held release; null = the client's turn. */
export type HoldStep = 'check' | 'settle' | 'reopen' | 'lift' | null;

export function holdStep(
  r: { status: string },
  hold: Pick<PayoutReleaseHold, 'execution' | 'reconciledAt' | 'reopenedAt'>,
  stage: ExecutionStage
): HoldStep {
  if (hold.execution === 'uncertain' && !hold.reconciledAt) return 'check';
  if (hold.reopenedAt) return r.status === 'signed' ? 'lift' : null;
  return stage === 'nothing_sent' ? 'reopen' : 'settle';
}

/** The oldest hold in force per release. */
export async function openHolds(
  releaseIds: string[],
  kind?: PayoutHoldKind
): Promise<Map<string, PayoutReleaseHold>> {
  if (!releaseIds.length) return new Map();
  const rows = await db
    .select()
    .from(payoutReleaseHolds)
    .where(
      and(
        inArray(payoutReleaseHolds.releaseId, releaseIds),
        isNull(payoutReleaseHolds.liftedAt),
        kind ? eq(payoutReleaseHolds.kind, kind) : undefined
      )
    )
    .orderBy(payoutReleaseHolds.placedAt);
  const out = new Map<string, PayoutReleaseHold>();
  for (const h of rows) if (!out.has(h.releaseId)) out.set(h.releaseId, h);
  return out;
}

/**
 * The one place where a returned payment lets its release go again. Call it
 * after the hold was lifted; while another hold is open, or the release is
 * stopped as a wrong assignment or has to be matched again, it stays stopped. `set` is written either
 * way. The caller holds the lock on the release.
 */
export async function clearHeldAt(
  tx: any,
  releaseId: string,
  set: Partial<typeof payoutReleases.$inferInsert> = {}
): Promise<void> {
  const [other] = await tx
    .select({ id: payoutReleaseHolds.id })
    .from(payoutReleaseHolds)
    .where(
      and(
        eq(payoutReleaseHolds.releaseId, releaseId),
        isNull(payoutReleaseHolds.liftedAt)
      )
    )
    .limit(1);
  const [release] = await tx
    .select({
      assignmentStoppedAt: payoutReleases.assignmentStoppedAt,
      matchedAt: payoutReleases.matchedAt,
      matchHeldAt: payoutReleases.matchHeldAt,
    })
    .from(payoutReleases)
    .where(eq(payoutReleases.id, releaseId));
  const stays =
    !!other || isStoppedByAssignment(release) || rematchPending(release);
  await tx
    .update(payoutReleases)
    .set({ ...set, ...(stays ? {} : { heldAt: null }), updatedAt: new Date() })
    .where(eq(payoutReleases.id, releaseId));
}

/** Transfers of replaced instructions, sent or not. */
export const replacedTransfers = (
  holds: Pick<PayoutReleaseHold, 'removedLines'>[]
): RemovedPayoutLine[] => holds.flatMap((h) => h.removedLines ?? []);

/** What went out under replaced instructions, in cents. */
export const replacedSentCents = (
  holds: Pick<PayoutReleaseHold, 'removedLines'>[]
): number =>
  replacedTransfers(holds)
    .filter((l) => l.sentOn)
    .reduce((sum, l) => sum + Math.round(Number(l.amount) * 100), 0);

/** The same per release; releases without such a transfer are left out. */
export async function replacedSent(
  releaseIds: string[],
  executor: Pick<typeof db, 'select'> = db
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!releaseIds.length) return out;
  const rows = await executor
    .select({
      releaseId: payoutReleaseHolds.releaseId,
      removedLines: payoutReleaseHolds.removedLines,
    })
    .from(payoutReleaseHolds)
    .where(
      and(
        inArray(payoutReleaseHolds.releaseId, releaseIds),
        isNotNull(payoutReleaseHolds.removedLines)
      )
    );
  for (const r of rows) {
    const cents = replacedSentCents([r]);
    if (cents) out.set(r.releaseId, (out.get(r.releaseId) ?? 0) + cents);
  }
  return out;
}

/** "Sent" reports of the law firm that nobody has answered. */
export async function openTransferReports(
  releaseIds: string[],
  executor: Pick<typeof db, 'select'> = db
): Promise<PayoutTransferReport[]> {
  if (!releaseIds.length) return [];
  return executor
    .select()
    .from(payoutTransferReports)
    .where(
      and(
        inArray(payoutTransferReports.releaseId, releaseIds),
        isNull(payoutTransferReports.resolvedAt)
      )
    );
}

/** The reason of a hold that `TransferReportService` places by itself. */
export const REPORTED_HOLD =
  'The law firm reported a stopped transfer as sent.';

export const REPORT_OPEN =
  'The law firm reported a stopped transfer as sent. A manager checks with the firm and answers that report first.';

/**
 * Why nothing of this release may be paid (again), whatever else is
 * checked; null = no such reason.
 */
export function doublePaymentRisk(
  holds: Pick<PayoutReleaseHold, 'removedLines'>[],
  openReports: number
): string | null {
  if (openReports) return REPORT_OPEN;
  const sent = replacedSentCents(holds);
  return sent
    ? `EUR ${(sent / 100).toFixed(2)} already went out under the replaced instruction. It is not paid again. If the money comes back, a manager takes that record back first.`
    : null;
}
