/**
 * A manager's decision on a partner conflict. When a friend's referral is on
 * record too, the manager says which of the two counts, and the other one is
 * ended in the same step, so that no refund stays uncounted for both.
 */

import { eq } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import {
  friendRewards,
  type FriendReward,
} from '../drizzle/schema/friend-referrals';
import type { ConflictWinner } from '../drizzle/schema/partners';
import { db } from '../utils/db';
import { introductionsOf } from './friend-referrals/facts';
import { FriendReferralError } from './friend-referrals/introductions';
import { friendIntroductionOfClaim } from './friend-referrals/on-record';
import { declineReward, voidIntroduction } from './friend-referrals/rewards';
import { holdsOf, resolvePartnerHold } from './partner-holds';

const CHANGED = 'The records changed. Load the page again before you decide.';

export async function decidePartnerConflict(
  claimId: string,
  input: { resolution: string; counts: ConflictWinner | null },
  actorId: string
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const [claim] = await tx
      .select({ partner: claimsTable.partner, userId: claimsTable.userId })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    if (!(await holdsOf(claimId, tx)).some((h) => !h.resolvedAt))
      throw new FriendReferralError('No open conflict');
    const friend = await friendIntroductionOfClaim(claimId, tx);
    const both = !!claim?.partner && !!friend?.blocksPartner;
    if (both && !input.counts)
      throw new FriendReferralError(
        "A friend's referral is on record too. Say whether the partner or the friend counts.",
        400
      );
    if (!both && input.counts) throw new FriendReferralError(CHANGED);
    if (input.counts === 'partner') {
      await endReferral(tx, claim.userId, input.resolution, actorId);
      if ((await friendIntroductionOfClaim(claimId, tx))?.blocksPartner)
        throw new FriendReferralError(CHANGED);
    }
    if (
      !(await resolvePartnerHold(
        claimId,
        input.resolution,
        actorId,
        input.counts,
        tx
      ))
    )
      throw new FriendReferralError('No open conflict');
  });
}

/** Declines the reward; before there is one, withdraws the introduction. */
async function endReferral(
  tx: any,
  friendUserId: string,
  resolution: string,
  actorId: string
): Promise<void> {
  const reason = `The partner counts: ${resolution}`;
  const [reward]: FriendReward[] = await tx
    .select()
    .from(friendRewards)
    .where(eq(friendRewards.friendUserId, friendUserId));
  if (reward?.settledOn)
    throw new FriendReferralError(
      `The friend's reward was paid on ${reward.settledOn}, so the partner cannot count for this refund. Decide that the friend counts.`
    );
  if (reward) return declineReward(reward.id, reason, actorId, tx);
  for (const i of await introductionsOf(tx, friendUserId))
    if (i.confirmedAt && !i.voidedAt)
      await voidIntroduction(i.id, reason, actorId, tx);
}
