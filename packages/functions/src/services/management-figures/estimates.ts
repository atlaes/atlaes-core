/**
 * The refund a manager expects on an order, in place of the estimate the
 * platform finds (pipeline-rules.ts). For the pipeline figures only: no fee,
 * decision, payout, task or e-mail follows from it.
 */

import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../utils/db';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { refundEstimates } from '../../drizzle/schema/refund-estimates';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { toCents } from './money';
import { openOrder, withdrawalInForce } from './pipeline';

export const estimateSchema = z.object({
  /** The gross refund of the whole case; null takes the value back. */
  amountEur: z
    .number({ invalid_type_error: 'Enter the expected refund' })
    .positive('Enter an amount above zero')
    .max(1_000_000, 'Enter an amount up to EUR 1,000,000')
    .refine(
      (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6,
      'Enter at most two decimals'
    )
    .nullable(),
  reason: z
    .string({ required_error: 'Enter a reason' })
    .trim()
    .min(3, 'Enter a reason')
    .max(1000),
});
export type EstimateInput = z.output<typeof estimateSchema>;

export class EstimateError extends Error {}

export async function setEstimate(
  claimId: string,
  input: EstimateInput,
  actorId: string
): Promise<void> {
  const amountEur =
    input.amountEur === null
      ? null
      : (toCents(input.amountEur) / 100).toFixed(2);
  await db.transaction(async (tx) => {
    // One entry at a time, so that `before` is the value it replaces.
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    const [order] = await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .leftJoin(contractWithdrawals, withdrawalInForce)
      .where(openOrder(claimId));
    if (!order)
      throw new EstimateError(
        'This is not an open order of a German pension refund. Reload the list.'
      );
    const [before] = await tx
      .select({ amountEur: refundEstimates.amountEur })
      .from(refundEstimates)
      .where(eq(refundEstimates.claimId, claimId))
      .orderBy(desc(refundEstimates.createdAt))
      .limit(1);
    if (amountEur === null && !before?.amountEur)
      throw new EstimateError('There is no staff value to take back.');
    await tx.insert(refundEstimates).values({
      claimId,
      amountEur,
      reason: input.reason,
      createdBy: actorId,
      // Not the start of the transaction: two entries keep their order.
      createdAt: new Date(),
    });
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'refund_estimate_set',
      resource: 'claim',
      resourceId: claimId,
      details: {
        before: before?.amountEur ?? null,
        after: amountEur,
        reason: input.reason,
      },
    });
  });
}

/** Every entry of a case, newest first. */
export async function estimateHistory(claimId: string) {
  const rows = await db
    .select({
      id: refundEstimates.id,
      amountEur: refundEstimates.amountEur,
      reason: refundEstimates.reason,
      by: users.email,
      at: refundEstimates.createdAt,
    })
    .from(refundEstimates)
    .leftJoin(users, eq(users.id, refundEstimates.createdBy))
    .where(eq(refundEstimates.claimId, claimId))
    .orderBy(desc(refundEstimates.createdAt));
  return rows.map(({ amountEur, ...r }) => ({
    ...r,
    amountCents: amountEur === null ? null : toCents(amountEur),
  }));
}
