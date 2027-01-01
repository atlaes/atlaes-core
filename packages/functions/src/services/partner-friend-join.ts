/**
 * Partners and friend referrals (tasks 138/139 and 131). One refund is
 * credited to a partner or to a friend, and where both are on record a
 * manager decides (./partner-friend-decision.ts). Until then the refund
 * counts for nobody, and there is an open hold with a task.
 */

import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import { friendReferrals } from '../drizzle/schema/friend-referrals';
import { db } from '../utils/db';
import {
  friendIntroductionOfClaim,
  friendIntroductionsOfClaims,
} from './friend-referrals/on-record';
import { partnerDef } from './partner-attribution';
import { holdsOf, openPartnerHold } from './partner-holds';
import { guarded } from './staff-tasks/guarded';

/**
 * The claims, at any stage, whose friend's referral stands in the way of a
 * partner: not declined, and a reward is still possible or was granted.
 */
export const friendReferralClaims = async (
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> =>
  new Set(
    [...(await friendIntroductionsOfClaims(claimIds, exec))]
      .filter(([, friend]) => friend.blocksPartner)
      .map(([id]) => id)
  );

/**
 * Opens the hold of a claim that has both. Safe to repeat: nothing happens
 * once a manager decided that the friend counts, until the partner changes.
 */
export async function flagFriendReferral(
  exec: any,
  claimId: string,
  partner: string | null,
  /** The daily check: any decision for the friend stands. */
  daily = false
): Promise<void> {
  if (!partner) return;
  if (!(await friendIntroductionOfClaim(claimId, exec))?.blocksPartner) return;
  const reason = `A friend's referral is on record too; the claim has ${partnerDef(partner)?.label ?? partner}`;
  const decided = (await holdsOf(claimId, exec)).some(
    (h) =>
      h.counts === 'friend' && (daily || h.reason.split('\n').includes(reason))
  );
  if (decided) return;
  await openPartnerHold(exec, {
    claimId,
    reason,
    source: 'system',
    actorId: null,
    // Decided for the partner before, and the friend is back on record.
    again: true,
  });
}

/**
 * A friend's referral begins to count, or counts again: every claim of that
 * person with a partner. A problem here never stops the referral; the daily
 * check repeats it.
 */
export const flagClaimsOfFriend = (
  exec: any,
  friendUserId: string | null
): Promise<void> =>
  guarded(exec, 'friend and partner', { friendUserId }, async (tx) => {
    if (!friendUserId) return;
    const claims: { id: string; partner: string | null }[] = await tx
      .select({ id: claimsTable.id, partner: claimsTable.partner })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.userId, friendUserId),
          isNotNull(claimsTable.partner)
        )
      );
    for (const c of claims) await flagFriendReferral(tx, c.id, c.partner);
  });

/** Daily: conflicts that no event reported, e.g. a refund that went on. */
export async function flagFriendsDaily(): Promise<void> {
  const claims: { id: string; partner: string | null }[] = await db
    .selectDistinct({ id: claimsTable.id, partner: claimsTable.partner })
    .from(claimsTable)
    .innerJoin(
      friendReferrals,
      eq(friendReferrals.friendUserId, claimsTable.userId)
    )
    .where(
      and(
        isNotNull(claimsTable.partner),
        isNotNull(friendReferrals.confirmedAt),
        isNull(friendReferrals.voidedAt)
      )
    );
  const both = await friendReferralClaims(claims.map((c) => c.id));
  for (const c of claims)
    if (both.has(c.id))
      await guarded(db, 'friend and partner', { claimId: c.id }, (tx) =>
        flagFriendReferral(tx, c.id, c.partner, true)
      );
}
