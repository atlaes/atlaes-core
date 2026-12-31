/** What staff see of friend referrals. */
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  friendCodes,
  friendReferrals,
  friendRewards,
  type FriendReferral,
  type FriendReward,
} from '../../drizzle/schema/friend-referrals';
import { users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  MIN_REFUND_CENTS,
  REWARD_CENTS,
  partnerOrder,
  type PartnerOrder,
} from '../../utils/friend-referral-rules';
import { whenTableExists } from '../../utils/missing-table';
import { PARTNER_REGISTER } from '../partner-attribution';
import { PayoutReleaseDetailService } from '../payout-flow/release-detail';
import { bankChoice, signedAccounts } from './account';
import { introductionsOf, partnerSources, peopleOf } from './facts';
import { FriendReferralError, audit } from './introductions';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const partnerName = (id: string) =>
  PARTNER_REGISTER.find((p) => p.id === id)?.label ?? id;

type People = Awaited<ReturnType<typeof peopleOf>>;
const person = (people: People, id: string | null) =>
  id ? { id, ...(people.get(id) ?? { name: null, email: null }) } : null;

const introduction = (i: FriendReferral, people: People) => ({
  id: i.id,
  referrer: person(people, i.referrerId),
  friendEmail: i.friendEmail,
  friend: person(people, i.friendUserId),
  entry: i.entry,
  introducedAt: i.introducedAt.toISOString(),
  dayOnly: i.dayOnly,
  note: i.note,
  conflict: i.conflictAt
    ? {
        note: i.conflictNote,
        at: i.conflictAt.toISOString(),
        by: i.conflictBy ? (people.get(i.conflictBy)?.email ?? null) : null,
      }
    : null,
  voided: i.voidedAt
    ? { at: i.voidedAt.toISOString(), reason: i.voidReason }
    : null,
});

async function sourcesOf(friendUserId: string, first?: FriendReferral) {
  return (await partnerSources(db, friendUserId)).map((s) => ({
    partner: partnerName(s.partner),
    at: iso(s.at),
    dayOnly: s.dayOnly,
    order: (first ? partnerOrder(first, s) : 'unclear') as PartnerOrder,
  }));
}

const REMARK_DAY = 24 * 60 * 60 * 1000;

/** Things a manager should ask about; they hold nothing by themselves. */
function remarks(first: FriendReferral | undefined, joined: Date | null) {
  const out: string[] = [];
  if (!first || !joined) return out;
  const gap = joined.getTime() - first.introducedAt.getTime();
  if (gap < 0 && !first.dayOnly)
    out.push('The person had an account before the introduction.');
  if (first.entry === 'signup' && gap > REMARK_DAY)
    out.push(
      'The code was used for this address, but the account was opened more than a day later. Ask the client who introduced them.'
    );
  return out;
}

async function rewardView(r: FriendReward) {
  const intros: FriendReferral[] = r.friendUserId
    ? await introductionsOf(db, r.friendUserId)
    : [];
  const people = await peopleOf(db, [
    r.referrerId,
    r.friendUserId,
    r.decidedBy,
    r.settledBy,
    ...intros.flatMap((i) => [i.referrerId, i.friendUserId, i.conflictBy]),
  ]);
  const first = intros.find((i) => i.id === r.referralId);
  const [friend] = r.friendUserId
    ? await db
        .select({ createdAt: users.createdAt })
        .from(users)
        .where(eq(users.id, r.friendUserId))
    : [];
  const [code] = r.referrerId
    ? await db
        .select()
        .from(friendCodes)
        .where(eq(friendCodes.userId, r.referrerId))
    : [];
  const choice = bankChoice(
    code ?? null,
    r.referrerId ? await signedAccounts(db, r.referrerId) : []
  );
  return {
    id: r.id,
    status: r.status,
    holdReasons: r.holdReasons,
    amountCents: r.amountCents,
    minRefundCents: r.minRefundCents,
    refundCents: r.refundCents,
    earnedAt: r.earnedAt.toISOString(),
    claimId: r.claimId,
    referrer: person(people, r.referrerId),
    friend: person(people, r.friendUserId),
    referralId: r.referralId,
    introductions: intros.map((i) => introduction(i, people)),
    partners: r.friendUserId ? await sourcesOf(r.friendUserId, first) : [],
    remarks: remarks(first, friend?.createdAt ?? null),
    /** Of the referrer, never the friend's payout account. */
    bank: {
      state: choice.state,
      account: choice.account
        ? {
            holder: choice.account.beneficiary.holder,
            bank: choice.account.beneficiary.bank,
            accountLabel: choice.account.beneficiary.accountLabel,
            accountEnding: choice.account.beneficiary.accountEnding,
          }
        : null,
    },
    decision: r.decidedAt
      ? {
          at: r.decidedAt.toISOString(),
          by: r.decidedBy ? (people.get(r.decidedBy)?.email ?? null) : null,
          note: r.decisionNote,
        }
      : null,
    settled: r.settledOn
      ? {
          on: r.settledOn,
          by: r.settledBy ? (people.get(r.settledBy)?.email ?? null) : null,
          note: r.settledNote,
        }
      : null,
  };
}

export type RewardFilter = 'todo' | 'all';

export async function listRewards(filter: RewardFilter) {
  const rows: FriendReward[] = await whenTableExists(
    () =>
      db
        .select()
        .from(friendRewards)
        .where(
          filter === 'todo'
            ? sql`${friendRewards.status} in ('review', 'held') or (${friendRewards.status} = 'approved' and ${friendRewards.settledOn} is null)`
            : undefined
        )
        .orderBy(desc(friendRewards.earnedAt), desc(friendRewards.id))
        .limit(200),
    []
  );
  return {
    terms: { amountCents: REWARD_CENTS, minRefundCents: MIN_REFUND_CENTS },
    rewards: await Promise.all(rows.map(rewardView)),
  };
}

export async function listIntroductions(q: { search?: string; page: number }) {
  const limit = 25;
  const like = `%${(q.search ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\\%_]/g, '\\$&')}%`;
  const where: SQL | undefined = q.search?.trim()
    ? or(
        sql`${friendReferrals.friendEmail} like ${like}`,
        sql`lower(${users.email}) like ${like}`,
        sql`exists (select 1 from ${friendCodes} fc where fc.user_id = "friend_referrals"."referrer_id" and lower(fc.code) like ${like})`
      )
    : undefined;
  const load = async () => {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(friendReferrals)
      .innerJoin(users, eq(users.id, friendReferrals.referrerId))
      .where(where);
    const rows: { i: FriendReferral }[] = await db
      .select({ i: friendReferrals })
      .from(friendReferrals)
      .innerJoin(users, eq(users.id, friendReferrals.referrerId))
      .where(where)
      .orderBy(desc(friendReferrals.introducedAt), desc(friendReferrals.id))
      .limit(limit)
      .offset((q.page - 1) * limit);
    const people = await peopleOf(
      db,
      rows.flatMap(({ i }) => [i.referrerId, i.friendUserId, i.conflictBy])
    );
    return {
      total: n,
      page: q.page,
      limit,
      introductions: rows.map(({ i }) => introduction(i, people)),
    };
  };
  return whenTableExists(load, {
    total: 0,
    page: 1,
    limit,
    introductions: [],
  });
}

type RewardMark = Pick<FriendReward, 'status' | 'holdReasons'>;

/**
 * On the claim, for everybody who works on it: who introduced this client,
 * and whether a reward is held. No amounts and no bank data.
 */
export async function claimReferral(claimId: string) {
  const [claim] = await db
    .select({ userId: claimsTable.userId })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim) throw new FriendReferralError('Claim not found', 404);
  const load = async () => {
    const intros: FriendReferral[] = await introductionsOf(db, claim.userId);
    const live = intros.filter((i) => !i.voidedAt);
    const [reward] = await db
      .select({
        status: friendRewards.status,
        holdReasons: friendRewards.holdReasons,
      })
      .from(friendRewards)
      .where(eq(friendRewards.friendUserId, claim.userId));
    const people = await peopleOf(
      db,
      intros.flatMap((i) => [i.referrerId, i.friendUserId, i.conflictBy])
    );
    return {
      introductions: intros.map((i) => introduction(i, people)),
      partners: live.length ? await sourcesOf(claim.userId, live[0]) : [],
      reward: (reward ?? null) as RewardMark | null,
    };
  };
  return whenTableExists(load, {
    introductions: [],
    partners: [],
    reward: null,
  });
}

/**
 * For the partner side (services/partners.ts does not call it yet): is a
 * friend's reward in question or granted for the client of this claim? Then
 * a commission for the same person needs a look first.
 */
export async function friendRewardOfClaim(claimId: string) {
  const [row] = await whenTableExists(
    () =>
      db
        .select({ status: friendRewards.status })
        .from(friendRewards)
        .innerJoin(
          claimsTable,
          eq(claimsTable.userId, friendRewards.friendUserId)
        )
        .where(
          and(
            eq(claimsTable.id, claimId),
            sql`${friendRewards.status} <> 'declined'`
          )
        ),
    []
  );
  return row?.status ?? null;
}

/**
 * The referrer's full bank details, from the signed instruction they chose.
 * Logged twice before anything is shown: for this reward here, and on the
 * referrer's claim by the payout service.
 */
export async function rewardBankDetails(
  id: string,
  actor: { id: string; email?: string }
) {
  const [r] = await db
    .select()
    .from(friendRewards)
    .where(eq(friendRewards.id, id));
  if (!r?.referrerId) throw new FriendReferralError('Reward not found', 404);
  if (r.status !== 'approved')
    throw new FriendReferralError(
      'Bank details are shown once the reward is approved.'
    );
  const [code] = await db
    .select()
    .from(friendCodes)
    .where(eq(friendCodes.userId, r.referrerId));
  const { account } = bankChoice(
    code ?? null,
    await signedAccounts(db, r.referrerId)
  );
  if (!account)
    throw new FriendReferralError(
      'The referrer has not chosen an account that is on file.',
      404
    );
  await audit(
    db,
    actor.id,
    'friend_reward_bank_details_shown',
    'friend_reward',
    id,
    { releaseId: account.releaseId, instructionVersion: account.version }
  );
  return PayoutReleaseDetailService.bankDetails(
    account.claimId,
    account.releaseId,
    account.version,
    actor
  );
}
