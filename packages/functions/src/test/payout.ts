import { db } from '../utils/db';
import { payoutDecisions } from '../drizzle/schema/payout';

/**
 * A published refund decision, as staff leave it. Recorded before the
 * funds it matches them by itself (GPR invoices wait for that match).
 */
export async function publishedDecision(claimId: string, amountEur: number) {
  const today = new Date().toISOString().slice(0, 10);
  const [row] = await db
    .insert(payoutDecisions)
    .values({
      claimId,
      receivedAt: today,
      atlaesReceivedAt: today,
      clientReviewBy: today,
      refundAmountEur: amountEur.toFixed(2),
      publishedAt: new Date(),
    })
    .returning();
  return row;
}
