/**
 * Spec v1.5: the client gets a current review date when the payout opens,
 * not one that ran out while the decision waited for the funds.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { currentReviewDate, formalDeadline, type IsoDate } from './deadlines';

/** Brings the review date up to date; true when it changed. */
export async function refreshReviewDate(
  d: typeof payoutDecisions.$inferSelect,
  today: IsoDate
): Promise<boolean> {
  if (d.reviewOutcome) return false;
  const reviewBy = currentReviewDate({
    today,
    reviewBy: d.clientReviewBy,
    setByAdmin: !!d.reviewDueVerifiedAt,
    deadline: formalDeadline(d, today).date,
  });
  if (reviewBy === d.clientReviewBy) return false;
  await db
    .update(payoutDecisions)
    .set({ clientReviewBy: reviewBy, updatedAt: new Date() })
    .where(eq(payoutDecisions.id, d.id));
  return true;
}
