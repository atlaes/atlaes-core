/**
 * The check in front of the first credit of a payout customer. Every way to
 * book funds passes it inside the booking transaction (payout-queue/funds).
 */

import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { mandateTerms } from '../../drizzle/schema/payout-customers';
import { payoutFeeConfig } from '../payout-flow/config';
import { bookingTerms, type BookingTerms } from './terms';

/** With the claim locked: no payment of this mandate is booked yet. */
export async function needsTermsCheck(
  tx: any,
  claimId: string
): Promise<boolean> {
  const [claim] = await tx
    .select({ payoutOnly: claimsTable.payoutOnly })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim?.payoutOnly) return false;
  const [live] = await tx
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    .limit(1);
  return !live;
}

/** The terms the first payment was booked with; a later one keeps them. */
export async function lockedTerms(
  claimId: string
): Promise<BookingTerms | null> {
  const [row] = await db
    .select({ terms: mandateTerms.terms })
    .from(mandateTerms)
    .innerJoin(payoutReleases, eq(payoutReleases.id, mandateTerms.releaseId))
    .where(
      and(
        eq(mandateTerms.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    .orderBy(desc(mandateTerms.verifiedAt))
    .limit(1);
  return row ? bookingTerms(row.terms, payoutFeeConfig()) : null;
}
