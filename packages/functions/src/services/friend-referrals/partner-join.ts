/**
 * JOIN WITH THE PARTNERS (lane Y9): the only place where this folder tells
 * them anything. At the merge the body becomes
 *
 *   await openPartnerHold(tx, { ...hold, source: 'system', actorId: null });
 *
 * from services/partner-holds.ts; nothing else changes here.
 */
import type { Executor } from '../staff-tasks/store';

/** A friend's referral began to count for a claim that has a partner. */
export async function reportToPartners(
  _tx: Executor,
  _hold: { claimId: string; reason: string }
): Promise<void> {
  // JOIN Y9: no partner holds on this branch.
}
