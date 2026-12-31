/**
 * For the partner side: did a friend introduce the client of a claim, and
 * may a partner be counted for it? Reads only, and only through the given
 * transaction. Imports nothing of the partners.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  friendReferrals,
  friendRewards,
  type FriendReferral,
  type FriendReward,
} from '../../drizzle/schema/friend-referrals';
import { users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  MIN_REFUND_CENTS,
  beforeOrder,
  groupBy,
  validIntroductions,
} from '../../utils/friend-referral-rules';
import { whenTableExists } from '../../utils/missing-table';
import type { Executor } from '../staff-tasks/store';
import {
  firstOrderAt,
  gprClaimsOf,
  refundRecordsOf,
  refundState,
  type GprClaim,
} from './facts';

/**
 * - `running`: no reward yet, but the refund can still earn one;
 * - `no_reward`: every refund of this person is over and none earned one,
 *   e.g. below the minimum. No reward can arise from what is on file;
 * - `undecided`: a reward waits for a manager, or is held;
 * - `approved`: granted, paid or not;
 * - `declined`: a manager refused it.
 */
export type FriendState =
  | 'running'
  | 'no_reward'
  | 'undecided'
  | 'approved'
  | 'declined';

export interface FriendOnRecord {
  referralId: string;
  introducedAt: Date;
  /** Only the day is known. */
  dayOnly: boolean;
  /** The introduction is from the day of the order. */
  orderUnclear: boolean;
  state: FriendState;
  /** The friend's referral stands in the way of a partner's commission. */
  blocksPartner: boolean;
  /** The day the reward was paid outside the platform. */
  settledOn: string | null;
}

/**
 * A claim that cannot earn a reward any more. Another draft of the person
 * is no order, so it does not keep the claims beside it waiting.
 */
const isOver = (
  c: GprClaim,
  askedFor: string,
  records: Awaited<ReturnType<typeof refundRecordsOf>>
): boolean => {
  if (c.claim.payoutOnly) return true;
  if (!c.claim.submittedAt && !c.ended && c.claim.id !== askedFor) return true;
  const { over, cents } = refundState(c, records);
  // High enough: the daily job opens the reward.
  return over && (cents === null || cents < MIN_REFUND_CENTS);
};

/**
 * For any number of claims, at any stage, with a fixed number of queries.
 * A claim that is missing in the answer has no friend's referral that
 * counts: nobody introduced the client, or the client never confirmed it.
 */
export async function friendIntroductionsOfClaims(
  claimIds: string[],
  exec: Executor = db
): Promise<Map<string, FriendOnRecord>> {
  if (!claimIds.length) return new Map();
  // In a savepoint: a missing table must not end the caller's transaction.
  return whenTableExists(
    () => exec.transaction((tx: Executor) => load(tx, claimIds)),
    new Map<string, FriendOnRecord>()
  );
}

export const friendIntroductionOfClaim = async (
  claimId: string,
  exec: Executor = db
): Promise<FriendOnRecord | null> =>
  (await friendIntroductionsOfClaims([claimId], exec)).get(claimId) ?? null;

async function load(
  tx: Executor,
  claimIds: string[]
): Promise<Map<string, FriendOnRecord>> {
  const found = new Map<string, FriendOnRecord>();
  const rows: { claimId: string; userId: string; i: FriendReferral }[] =
    await tx
      .select({
        claimId: claimsTable.id,
        userId: claimsTable.userId,
        i: friendReferrals,
      })
      .from(friendReferrals)
      .innerJoin(
        users,
        or(
          eq(users.id, friendReferrals.friendUserId),
          and(
            isNull(friendReferrals.friendUserId),
            eq(sql`lower(${users.email})`, friendReferrals.friendEmail)
          )
        )
      )
      .innerJoin(claimsTable, eq(claimsTable.userId, users.id))
      .where(
        and(
          isNotNull(friendReferrals.confirmedAt),
          isNull(friendReferrals.voidedAt),
          // One parameter, however many claims the report asks for.
          sql`${claimsTable.id} in (select x::uuid from jsonb_array_elements_text(${JSON.stringify(claimIds)}::jsonb) x)`
        )
      );
  if (!rows.length) return found;
  const people = [...new Set(rows.map((r) => r.userId))];
  const claims = await gprClaimsOf(tx, people);
  const records = await refundRecordsOf(tx, claims);
  const rewards = new Map<string | null, FriendReward>(
    (
      (await tx
        .select()
        .from(friendRewards)
        .where(inArray(friendRewards.friendUserId, people))) as FriendReward[]
    ).map((r) => [r.friendUserId, r])
  );
  const claimsOf = groupBy(claims, (c) => c.claim.userId);
  for (const [claimId, own] of groupBy(rows, (r) => r.claimId)) {
    const { userId } = own[0];
    const theirs = claimsOf.get(userId) ?? [];
    // Pension refunds only: friends are paid for nothing else.
    if (!theirs.some((c) => c.claim.id === claimId)) continue;
    const ordered = firstOrderAt(theirs);
    const [first] = validIntroductions(
      own.map((r) => r.i),
      userId,
      ordered
    );
    if (!first) continue;
    const reward = rewards.get(userId);
    const state: FriendState = !reward
      ? theirs.every((c) => isOver(c, claimId, records))
        ? 'no_reward'
        : 'running'
      : reward.status === 'approved' || reward.status === 'declined'
        ? reward.status
        : 'undecided';
    found.set(claimId, {
      referralId: first.id,
      introducedAt: first.introducedAt,
      dayOnly: first.dayOnly,
      orderUnclear: beforeOrder(first, ordered) === 'unclear',
      state,
      blocksPartner: state !== 'no_reward' && state !== 'declined',
      settledOn: reward?.settledOn ?? null,
    });
  }
  return found;
}
