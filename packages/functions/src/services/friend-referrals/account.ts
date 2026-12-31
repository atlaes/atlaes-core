/**
 * The referral card in the client's account. It appears when their own
 * refund is complete, whatever they did about a review. It says nothing
 * about the friends: no name, no progress, not even that one signed up.
 */
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  friendCodes,
  friendRewards,
} from '../../drizzle/schema/friend-referrals';
import { payoutReleases } from '../../drizzle/schema/payout';
import { users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  MIN_REFUND_CENTS,
  REWARD_CENTS,
} from '../../utils/friend-referral-rules';
import { whenTableExists } from '../../utils/missing-table';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { maskedBeneficiary } from '../payout-flow/release-detail';
import { recordServiceEvent } from '../service-events';
import type { Executor } from '../staff-tasks/store';
import { finishedRefundCents, gprClaimsOf } from './facts';
import {
  FriendReferralError,
  addIntroduction,
  audit,
  codeFor,
} from './introductions';

/** Signed payment instructions of this client that are in force. */
export async function signedAccounts(tx: Executor, userId: string) {
  const rows = await tx
    .select({
      releaseId: payoutReleases.id,
      claimId: payoutReleases.claimId,
      version: payoutReleases.instructionVersion,
      account: payoutReleases.account,
    })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        eq(claimsTable.userId, userId),
        eq(payoutReleases.status, 'signed'),
        isNotNull(payoutReleases.account)
      )
    )
    .orderBy(asc(payoutReleases.signedAt), asc(payoutReleases.id));
  return rows.map(
    (r: {
      releaseId: string;
      claimId: string;
      version: number;
      account: Parameters<typeof maskedBeneficiary>[0];
    }) => ({
      releaseId: r.releaseId,
      claimId: r.claimId,
      version: r.version,
      beneficiary: maskedBeneficiary(r.account)!,
    })
  );
}
type SignedAccount = Awaited<ReturnType<typeof signedAccounts>>[number];

/**
 * `changed`: they chose an account whose instruction was replaced since.
 * It is never swapped for the new one by itself.
 */
export type BankChoice =
  | { state: 'missing' | 'other' | 'changed'; account: null }
  | { state: 'chosen'; account: SignedAccount };

export function bankChoice(
  code: typeof friendCodes.$inferSelect | null,
  accounts: SignedAccount[]
): BankChoice {
  if (code?.bankOther) return { state: 'other', account: null };
  if (code?.bankVersion === null || code?.bankVersion === undefined)
    return { state: 'missing', account: null };
  const account = accounts.find(
    (a) => a.releaseId === code.bankReleaseId && a.version === code.bankVersion
  );
  return account
    ? { state: 'chosen', account }
    : { state: 'changed', account: null };
}

async function hasFinishedRefund(userId: string): Promise<boolean> {
  for (const c of await gprClaimsOf(db, userId))
    if (((await finishedRefundCents(db, c)) ?? 0) > 0) return true;
  return false;
}

const codeRow = async (userId: string) =>
  (
    await db.select().from(friendCodes).where(eq(friendCodes.userId, userId))
  )[0] ?? null;

/** Null: no card. */
async function loadCard(userId: string) {
  const owed = await db
    .select()
    .from(friendRewards)
    .where(
      and(
        eq(friendRewards.referrerId, userId),
        eq(friendRewards.status, 'approved')
      )
    )
    .orderBy(asc(friendRewards.decidedAt));
  const { enabled } = await OpsSettingsService.friendReferrals();
  const offered = enabled && (await hasFinishedRefund(userId));
  // Switched off later: a reward that is owed still needs its account.
  if (!offered && !owed.length) return null;
  const row = await codeRow(userId);
  const accounts = await signedAccounts(db, userId);
  const choice = bankChoice(row, accounts);
  const shown = (a: SignedAccount) => ({
    releaseId: a.releaseId,
    version: a.version,
    holder: a.beneficiary.holder,
    bank: a.beneficiary.bank,
    accountLabel: a.beneficiary.accountLabel,
    accountEnding: a.beneficiary.accountEnding,
  });
  return {
    offered,
    /** Null until the client has seen the card for the first time. */
    code: offered ? (row?.code ?? null) : null,
    rewardEur: REWARD_CENTS / 100,
    minRefundEur: MIN_REFUND_CENTS / 100,
    rewards: owed.map((r) => ({
      amountEur: r.amountCents / 100,
      approvedOn: r.decidedAt ? todayBerlin(r.decidedAt) : null,
      settledOn: r.settledOn,
    })),
    accounts: accounts.map(shown),
    account: {
      state: choice.state,
      chosen: choice.account ? shown(choice.account) : null,
    },
  };
}

export const clientCard = (userId: string) =>
  whenTableExists(() => loadCard(userId), null);

/** The client sees the card: their code, and "offered" once. */
export async function openCard(userId: string) {
  const card = await clientCard(userId);
  if (!card?.offered || card.code) return card;
  const { code } = await codeFor(db, userId);
  await recordServiceEvent({
    event: 'referral_offered',
    key: `user:${userId}`,
    userId,
    source: 'account_card',
    route: 'account',
  });
  return { ...card, code };
}

export async function chooseAccount(
  userId: string,
  choice: { releaseId: string; version: number } | 'other'
) {
  if (!(await clientCard(userId)))
    throw new FriendReferralError('Not found', 404);
  if (choice !== 'other') {
    const accounts = await signedAccounts(db, userId);
    if (
      !accounts.some(
        (a: SignedAccount) =>
          a.releaseId === choice.releaseId && a.version === choice.version
      )
    )
      throw new FriendReferralError(
        'This account has changed. Please reload the page and choose again.'
      );
  }
  await db.transaction(async (tx) => {
    await codeFor(tx, userId);
    await tx
      .update(friendCodes)
      .set({
        bankReleaseId: choice === 'other' ? null : choice.releaseId,
        bankVersion: choice === 'other' ? null : choice.version,
        bankOther: choice === 'other',
        bankChosenAt: new Date(),
      })
      .where(eq(friendCodes.userId, userId));
    // Which signed instruction, never what is in it.
    await audit(
      tx,
      userId,
      'friend_reward_account_chosen',
      'friend_code',
      userId,
      choice === 'other' ? { other: true } : { ...choice }
    );
  });
  return clientCard(userId);
}

/** A friend with an account already types the code in, before they order. */
export async function enterCode(
  userId: string,
  code: string | null
): Promise<void> {
  const wrong = new FriendReferralError(
    'We do not know this code. Please check it.',
    400
  );
  if (!code) throw wrong;
  const [owner] = await db
    .select({ userId: friendCodes.userId })
    .from(friendCodes)
    .where(eq(friendCodes.code, code));
  if (!owner) throw wrong;
  const [me] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!me) throw wrong;
  const { outcome } = await db.transaction((tx) =>
    addIntroduction(tx, {
      referrerId: owner.userId,
      email: me.email,
      entry: 'account',
      introducedAt: new Date(),
    })
  );
  if (outcome === 'unknown_code') throw wrong;
  if (outcome === 'self')
    throw new FriendReferralError('This is your own code.', 400);
  if (outcome === 'existing_client')
    throw new FriendReferralError(
      'A friend’s code can only be added before you order your refund.'
    );
}
