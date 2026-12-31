/**
 * The payout customer a credit was entered for. Booking it on another case
 * takes it away from that person, so it needs a confirmation that names
 * them. A credit without such a record is not touched by this.
 */

import { eq } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutCustomers } from '../../drizzle/schema/payout-customers';
import { statementLines } from '../../drizzle/schema/payout-queue';
import { auditLogs } from '../../drizzle/schema/shared';

export const CREDIT_OF_OTHER_CUSTOMER = 'credit_of_other_customer';

export interface CreditHolder {
  id: string;
  claimId: string;
  name: string;
  /** A manager freed it: it was entered for the wrong person. */
  released: boolean;
}

/** Inside the booking: line and record stay as read until it is done. */
export async function otherHolder(
  tx: any,
  lineId: string,
  claimId: string
): Promise<CreditHolder | null> {
  // The line first, as when a customer is created from it.
  await tx
    .select({ id: statementLines.id })
    .from(statementLines)
    .where(eq(statementLines.id, lineId))
    .for('update');
  const [row] = await tx
    .select()
    .from(payoutCustomers)
    .where(eq(payoutCustomers.statementLineId, lineId))
    .for('update');
  if (!row || row.claimId === claimId) return null;
  const [claim] = await tx
    .select({ first: claimsTable.firstName, last: claimsTable.lastName })
    .from(claimsTable)
    .where(eq(claimsTable.id, row.claimId));
  return {
    id: row.id,
    claimId: row.claimId,
    name:
      [claim?.first, claim?.last].filter(Boolean).join(' ') ||
      'a customer without a name',
    released: !!row.itemReleasedAt,
  };
}

/** The credit is booked elsewhere now; the record keeps its history. */
export async function takeFromHolder(
  tx: any,
  holder: CreditHolder,
  p: { lineId: string; toClaimId: string; actorId: string }
): Promise<void> {
  await tx
    .update(payoutCustomers)
    .set({ statementLineId: null })
    .where(eq(payoutCustomers.id, holder.id));
  await tx.insert(auditLogs).values({
    userId: p.actorId,
    action: 'payout_customer_source_freed',
    resource: 'claim',
    resourceId: holder.claimId,
    details: {
      letterId: null,
      statementLineId: p.lineId,
      usedNowFor: p.toClaimId,
      confirmed: true,
      booked: true,
    },
  });
}
