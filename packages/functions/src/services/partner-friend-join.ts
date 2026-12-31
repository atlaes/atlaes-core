/**
 * JOIN WITH THE FRIEND REFERRALS (lane Y8): the only place where the partner
 * code asks them anything. At the merge, the body below becomes a call of
 * Y8's function; nothing else changes here.
 *
 * Wanted: the claims, at any stage, that have a friend referral on record
 * which was not declined. It has to return none while its tables are
 * missing, and to use `exec`, which may be a transaction.
 *
 * Used by the partner report (such a refund does not count until a manager
 * has decided) and by services/refund-introductions.ts (a manager's task
 * when such a claim gets a partner).
 */

import { db } from '../utils/db';

export async function friendReferralClaims(
  _claimIds: string[],
  _exec: any = db
): Promise<Set<string>> {
  // JOIN Y8: no friend referrals on this branch.
  return new Set();
}
