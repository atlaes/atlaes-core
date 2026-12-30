/**
 * What a hold on one release means (bank-change.ts places and lifts it).
 * Reading only, so the queue, the e-mails and the overview can use it.
 */

import { and, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  payoutReleaseHolds,
  type PayoutReleaseHold,
} from '../../drizzle/schema/payout-holds';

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
  releaseIds: string[]
): Promise<Map<string, PayoutReleaseHold>> {
  if (!releaseIds.length) return new Map();
  const rows = await db
    .select()
    .from(payoutReleaseHolds)
    .where(
      and(
        inArray(payoutReleaseHolds.releaseId, releaseIds),
        isNull(payoutReleaseHolds.liftedAt)
      )
    )
    .orderBy(payoutReleaseHolds.placedAt);
  const out = new Map<string, PayoutReleaseHold>();
  for (const h of rows) if (!out.has(h.releaseId)) out.set(h.releaseId, h);
  return out;
}
