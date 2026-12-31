/**
 * The reward of a referral. It appears by itself when the friend's refund
 * is complete, and then waits for a manager: nothing is paid, invoiced or
 * e-mailed from here, and the friend's claim is never touched. Any doubt
 * (a partner, the same person, a reported conflict) holds the reward only.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  friendReferrals,
  friendRewards,
  type FriendReward,
} from '../../drizzle/schema/friend-referrals';
import { users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  HOLD_REASONS,
  MIN_REFUND_CENTS,
  REWARD_CENTS,
  REWARD_CURRENCY,
  isOpenReward,
  type EndedApproval,
  type HoldReason,
} from '../../utils/friend-referral-rules';
import { isMissingTable } from '../../utils/missing-table';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import { flagClaimsOfFriend, flagFriendsDaily } from '../partner-friend-join';
import { refreshPartnerRegister } from '../partner-register-store';
import { recordServiceEvent } from '../service-events';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { earnedReward, introductionsOf, refundGoneAt } from './facts';
import {
  FriendReferralError,
  addIntroduction,
  audit,
  confirmIntroduction,
  linkFriends,
} from './introductions';

const rewardKey = (id: string) => `friend_reward:${id}`;

/**
 * Open until the reward is declined, or approved and settled outside; again
 * open while a paid reward waits for the decision on getting it back.
 */
export function syncRewardTask(
  exec: Executor,
  rewardId: string,
  actorId: string | null = null
): Promise<void> {
  return guarded(exec, 'friend reward', { rewardId }, async (tx) => {
    const [r]: FriendReward[] = await tx
      .select()
      .from(friendRewards)
      .where(eq(friendRewards.id, rewardId));
    const goneAfterwards = r?.recovery === 'open';
    if (!r || r.status === 'declined' || (r.settledOn && !goneAfterwards)) {
      await closeForSource(
        tx,
        { dedupeKeys: [rewardKey(rewardId)] },
        { actorId, reason: 'Settled under Friend referrals' }
      );
      return;
    }
    await openForSource(tx, {
      type: 'friend_reward',
      dedupeKey: rewardKey(r.id),
      source: { type: 'friend_reward', id: r.id },
      claimId: r.claimId,
      title: goneAfterwards
        ? 'Friend referral: get the reward back?'
        : r.status === 'approved'
          ? 'Friend referral: credit note and transfer'
          : 'Decide on a friend referral reward',
      detail: goneAfterwards
        ? `The reward was paid on ${r.settledOn}, and the refund it was for is gone. Decide under Friend referrals whether the referrer pays it back.`
        : r.status === 'approved'
          ? 'Approved. Make the credit note and the transfer outside the platform, then record the day under Friend referrals.'
          : r.status === 'held'
            ? `Held: ${r.holdReasons.map((h) => HOLD_REASONS[h]).join('; ')}. The claim goes on as usual.`
            : 'The refund of a referred client is complete. Check the introduction and decide.',
      receivedAt: r.earnedAt,
      rule: 'friend_reward',
      actorId,
      onClosed: 'new_clock',
    });
  });
}

const lockReward = async (
  tx: Executor,
  id: string
): Promise<FriendReward | null> =>
  (
    await tx
      .select()
      .from(friendRewards)
      .where(eq(friendRewards.id, id))
      .for('update')
  )[0] ?? null;

/**
 * Brings a reward in line with the records as they are now, and back to the
 * manager. Without a complete refund it is held.
 */
async function refresh(
  tx: Executor,
  r: FriendReward,
  actorId: string | null
): Promise<{ row: FriendReward; earned: boolean }> {
  const now = new Date();
  const facts = r.friendUserId ? await earnedReward(tx, r.friendUserId) : null;
  const holdReasons: HoldReason[] = [
    ...(facts?.holdReasons ?? []),
    ...(facts?.best ? [] : (['refund_gone'] as const)),
  ];
  const set: Partial<FriendReward> = facts
    ? {
        referralId: facts.first.id,
        referrerId: facts.first.referrerId,
        holdReasons,
        status: holdReasons.length ? 'held' : 'review',
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        ...(facts.best ?? {}),
      }
    : {
        status: 'declined',
        decidedAt: now,
        decidedBy: actorId,
        decisionNote: 'No valid introduction is left',
      };
  const [row] = await tx
    .update(friendRewards)
    .set({ ...set, updatedAt: now })
    .where(eq(friendRewards.id, r.id))
    .returning();
  await syncRewardTask(tx, r.id, actorId);
  return { row, earned: !!facts?.best };
}

/**
 * Why an approval does not stand any more; empty: it stands. What the
 * manager saw when they approved (`holdReasons` of the row) is accepted.
 */
export async function changedSinceApproval(
  tx: Executor,
  r: FriendReward
): Promise<HoldReason[]> {
  // The account of the friend was deleted: nothing left to compare.
  if (!r.friendUserId) return [];
  const facts = await earnedReward(tx, r.friendUserId);
  if (!facts?.best || facts.best.claimId !== r.claimId) return ['refund_gone'];
  const added = facts.holdReasons.filter((h) => !r.holdReasons.includes(h));
  return facts.first.referrerId === r.referrerId || added.length
    ? added
    : ['two_referrers'];
}

const endOf = (r: FriendReward): EndedApproval => ({
  at: new Date().toISOString(),
  approvedAt: r.decidedAt?.toISOString() ?? null,
  approvedBy: r.decidedBy,
  note: r.decisionNote,
});

/**
 * An approved reward that is not recorded as paid goes back to the manager
 * when the refund was taken back or something new speaks against it.
 */
async function recheckApproval(
  tx: Executor,
  r: FriendReward,
  actorId: string | null
): Promise<boolean> {
  if (r.status !== 'approved' || r.settledOn) return true;
  const changed = await changedSinceApproval(tx, r);
  if (!changed.length) return true;
  await refresh(tx, r, actorId);
  await tx
    .update(friendRewards)
    .set({ endedApproval: endOf(r) })
    .where(eq(friendRewards.id, r.id));
  await audit(
    tx,
    actorId,
    'friend_reward_approval_ended',
    'friend_reward',
    r.id,
    {
      reasons: changed,
      approvedAt: r.decidedAt?.toISOString() ?? null,
      approvedBy: r.decidedBy,
      note: r.decisionNote,
    }
  );
  return false;
}

export const APPROVAL_ENDED =
  'The records changed since the approval, so the reward is held. Check it again.';

/** Before anything is done with an approval; false: the reward is held now. */
export const approvalStands = (id: string, actorId: string): Promise<boolean> =>
  db.transaction(async (tx) => {
    const r = await lockReward(tx, id);
    return !r || recheckApproval(tx, r, actorId);
  });

/**
 * Daily, and safe to repeat: new rewards for referred clients whose refund
 * is complete, and those not paid yet checked again.
 */
export async function evaluateRewards(): Promise<{
  opened: number;
  failed: number;
}> {
  const friends: { id: string }[] = await db
    .selectDistinct({ id: users.id })
    .from(friendReferrals)
    .innerJoin(users, eq(users.id, friendReferrals.friendUserId))
    .innerJoin(claimsTable, eq(claimsTable.userId, users.id))
    .leftJoin(friendRewards, eq(friendRewards.friendUserId, users.id))
    .where(
      and(
        isNull(friendReferrals.voidedAt),
        isNotNull(friendReferrals.confirmedAt),
        isNotNull(claimsTable.submittedAt),
        isNull(friendRewards.id)
      )
    );
  let opened = 0;
  let failed = 0;
  let firstError: unknown;
  const attempt = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      failed += 1;
      firstError ??= error;
    }
  };
  for (const { id } of friends)
    await attempt(() =>
      db.transaction(async (tx) => {
        const facts = await earnedReward(tx, id);
        if (!facts?.best) return;
        const [row] = await tx
          .insert(friendRewards)
          .values({
            referralId: facts.first.id,
            referrerId: facts.first.referrerId,
            friendUserId: id,
            ...facts.best,
            amountCents: REWARD_CENTS,
            minRefundCents: MIN_REFUND_CENTS,
            status: facts.holdReasons.length ? 'held' : 'review',
            holdReasons: facts.holdReasons,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) return;
        await syncRewardTask(tx, row.id);
        opened += 1;
      })
    );
  const unpaid: { id: string }[] = await db
    .select({ id: friendRewards.id })
    .from(friendRewards)
    .where(
      or(
        inArray(friendRewards.status, ['review', 'held']),
        and(
          eq(friendRewards.status, 'approved'),
          isNull(friendRewards.settledOn)
        )
      )
    );
  for (const { id } of unpaid)
    await attempt(() =>
      db.transaction(async (tx) => {
        const r = await lockReward(tx, id);
        if (!r) return;
        if (isOpenReward(r.status)) await refresh(tx, r, null);
        else await recheckApproval(tx, r, null);
      })
    );
  if (failed && !opened && failed === friends.length + unpaid.length)
    throw firstError;
  return { opened, failed };
}

export async function runFriendReferralsDaily(
  problem: (part: string, error: unknown) => void
): Promise<{ linked: number; opened: number } | null> {
  try {
    // The tasks name the partners.
    await refreshPartnerRegister();
    const linked = await linkFriends();
    const { opened, failed } = await evaluateRewards();
    if (failed) problem('Friend referrals', `${failed} not checked`);
    await flagFriendsDaily();
    return { linked, opened };
  } catch (error) {
    // Deployed before its migration: nothing to do yet.
    if (!isMissingTable(error)) problem('Friend referrals', error);
    return null;
  }
}

const sameReasons = (a: HoldReason[], b: HoldReason[]) =>
  [...a].sort().join() === [...b].sort().join();

export interface Approval {
  note: string | null;
  /** What the manager saw; anything new has to be read first. */
  seenReasons: HoldReason[];
  /** With a partner in the records: no commission is paid for this person. */
  partnerNotPaid: boolean;
}

export async function approveReward(
  id: string,
  input: Approval,
  actorId: string
): Promise<void> {
  const refused = await db.transaction(async (tx) => {
    const r = await lockReward(tx, id);
    if (!r) return new FriendReferralError('Reward not found', 404);
    if (!isOpenReward(r.status))
      return new FriendReferralError('This reward was decided already.');
    // Kept also when the approval is refused, so the page shows the reason.
    const { row, earned } = await refresh(tx, r, actorId);
    if (!isOpenReward(row.status))
      return new FriendReferralError(
        'No valid introduction is left, so no reward is owed.'
      );
    if (!earned || !row.referrerId)
      return new FriendReferralError(
        'The refund is not complete any more, or it is below the minimum. The reward stays open.'
      );
    if (!sameReasons(row.holdReasons, input.seenReasons))
      return new FriendReferralError(
        'The records changed. Check the reward again before you approve it.'
      );
    if (row.holdReasons.length && !input.note)
      return new FriendReferralError('Write why the reward is owed.', 400);
    if (row.holdReasons.includes('partner') && !input.partnerNotPaid)
      return new FriendReferralError(
        'Confirm that no partner is paid for this person.',
        400
      );
    const now = new Date();
    await tx
      .update(friendRewards)
      .set({
        status: 'approved',
        decidedAt: now,
        decidedBy: actorId,
        decisionNote: input.note,
        endedApproval: null,
        updatedAt: now,
      })
      .where(eq(friendRewards.id, id));
    await audit(tx, actorId, 'friend_reward_approved', 'friend_reward', id, {
      referrerId: row.referrerId,
      claimId: row.claimId,
      amountCents: row.amountCents,
      refundCents: row.refundCents,
      holdReasons: row.holdReasons,
      partnerNotPaid: input.partnerNotPaid,
      note: input.note,
    });
    await recordServiceEvent(
      {
        event: 'referral_reward_owed',
        key: `friend_reward:${id}`,
        userId: row.referrerId,
        source: 'friend_referrals',
        route: 'staff',
        reference: id,
        amountCents: row.amountCents,
        currency: REWARD_CURRENCY,
        actorId,
      },
      tx
    );
    await syncRewardTask(tx, id, actorId);
    return null;
  });
  if (refused) throw refused;
}

/** One change of a reward under its lock, with an audit entry. */
async function change(
  id: string,
  actorId: string,
  action: string,
  note: string | null,
  allowed: (r: FriendReward) => string | null,
  setOf: Partial<FriendReward> | ((r: FriendReward) => Partial<FriendReward>),
  /** Only while the approval stands; otherwise the reward is held now. */
  needsApproval = false,
  exec: Executor = db
): Promise<void> {
  const ended: boolean = await exec.transaction(async (tx: Executor) => {
    const r = await lockReward(tx, id);
    if (!r) throw new FriendReferralError('Reward not found', 404);
    const refused = allowed(r);
    if (refused) throw new FriendReferralError(refused);
    // Returned, not thrown: that the reward is held now has to stay.
    if (needsApproval && !(await recheckApproval(tx, r, actorId))) return true;
    const set = typeof setOf === 'function' ? setOf(r) : setOf;
    await tx
      .update(friendRewards)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(friendRewards.id, id));
    await audit(tx, actorId, action, 'friend_reward', id, {
      from: r.status,
      note,
      ...(set.settledOn ? { settledOn: set.settledOn } : {}),
    });
    await syncRewardTask(tx, id, actorId);
    return false;
  });
  if (ended) throw new FriendReferralError(APPROVAL_ENDED);
}

/** Also takes an approval back, until the reward is recorded as paid. */
export const declineReward = (
  id: string,
  note: string,
  actorId: string,
  exec: Executor = db
) =>
  change(
    id,
    actorId,
    'friend_reward_declined',
    note,
    (r) =>
      r.settledOn
        ? 'This reward is recorded as paid already.'
        : r.status === 'declined'
          ? 'This reward was decided already.'
          : null,
    (r) => ({
      status: 'declined',
      decidedAt: new Date(),
      decidedBy: actorId,
      decisionNote: note,
      ...(r.status === 'approved' ? { endedApproval: endOf(r) } : {}),
    }),
    false,
    exec
  );

/** A refusal was a mistake: checked again from the records. */
export async function reopenReward(
  id: string,
  note: string,
  actorId: string
): Promise<void> {
  await db.transaction(async (tx) => {
    const r = await lockReward(tx, id);
    if (!r) throw new FriendReferralError('Reward not found', 404);
    if (r.status !== 'declined')
      throw new FriendReferralError(
        'Only a declined reward can be opened again.'
      );
    const { row } = await refresh(tx, r, actorId);
    if (row.status === 'declined')
      throw new FriendReferralError('There is no valid introduction.');
    await audit(tx, actorId, 'friend_reward_reopened', 'friend_reward', id, {
      note,
      before: r.decisionNote,
    });
    await flagClaimsOfFriend(tx, r.friendUserId);
  });
}

/** The credit note and the transfer were made outside the platform. */
export async function settleReward(
  id: string,
  input: { settledOn: string; note: string | null },
  actorId: string
): Promise<void> {
  if (!isIsoDate(input.settledOn) || input.settledOn > todayBerlin(new Date()))
    throw new FriendReferralError('Enter the day of the transfer', 400);
  return change(
    id,
    actorId,
    'friend_reward_settled',
    input.note,
    (r) =>
      r.status !== 'approved'
        ? r.status === 'held'
          ? 'This reward is held. Decide on it first.'
          : 'Approve the reward first.'
        : r.settledOn
          ? 'This reward is recorded as paid already.'
          : null,
    {
      settledOn: input.settledOn,
      settledBy: actorId,
      settledNote: input.note,
    },
    true
  );
}

/**
 * Can a transfer still be recorded that was made before the refund was
 * gone? Only under an approval that ended without a payment on record, and
 * only while the refund is gone: otherwise it is approved again first.
 * `goneOn`: the day the cancellation was recorded.
 */
export async function latePayment(
  tx: Executor,
  r: FriendReward
): Promise<{ approvedOn: string | null; goneOn: string } | null> {
  const ended = r.endedApproval;
  if (!ended || r.settledOn || r.status === 'approved') return null;
  if (r.friendUserId && (await earnedReward(tx, r.friendUserId))?.best)
    return null;
  const approvedAt = ended.approvedAt ? new Date(ended.approvedAt) : null;
  const noticed = new Date(ended.at);
  const gone = r.claimId
    ? await refundGoneAt(tx, r.claimId, approvedAt ?? noticed)
    : null;
  return {
    approvedOn: approvedAt && todayBerlin(approvedAt),
    goneOn: todayBerlin(gone ?? noticed),
  };
}

export interface LatePayment {
  settledOn: string;
  reason: string;
  /** Needed when the day is not before the cancellation. */
  madeAnyway: string | null;
}

/** The reward was really paid; a manager decides next on getting it back. */
export async function recordLatePayment(
  id: string,
  input: LatePayment,
  actorId: string
): Promise<void> {
  if (!isIsoDate(input.settledOn))
    throw new FriendReferralError('Enter the day of the transfer', 400);
  if (input.settledOn > todayBerlin(new Date()))
    throw new FriendReferralError(
      'The day of the transfer is in the future. Enter the day it was made.',
      400
    );
  await db.transaction(async (tx) => {
    const r = await lockReward(tx, id);
    if (!r) throw new FriendReferralError('Reward not found', 404);
    if (r.settledOn)
      throw new FriendReferralError('This reward is recorded as paid already.');
    const late = await latePayment(tx, r);
    if (!late)
      throw new FriendReferralError(
        'This is only for a transfer made under an approval that ended because the refund is gone. Otherwise approve the reward and record it as paid.'
      );
    if (late.approvedOn && input.settledOn < late.approvedOn)
      throw new FriendReferralError(
        `The reward was approved on ${late.approvedOn}. The transfer cannot be from before that day.`,
        400
      );
    const before = input.settledOn < late.goneOn;
    if (!before && !input.madeAnyway)
      throw new FriendReferralError(
        `The cancellation was recorded on ${late.goneOn}. Confirm in words that the transfer was made anyway.`,
        400
      );
    const ended = r.endedApproval as EndedApproval;
    const now = new Date();
    await tx
      .update(friendRewards)
      .set({
        status: 'approved',
        decidedAt: ended.approvedAt ? new Date(ended.approvedAt) : null,
        // Null when that account was deleted since.
        decidedBy: sql`(select u.id from ${users} u where u.id = ${ended.approvedBy}::uuid)`,
        decisionNote: ended.note,
        settledOn: input.settledOn,
        settledBy: actorId,
        settledNote: [
          input.reason,
          before ? null : `Made anyway: ${input.madeAnyway}`,
        ]
          .filter(Boolean)
          .join(' '),
        recovery: 'open',
        updatedAt: now,
      })
      .where(eq(friendRewards.id, id));
    await audit(tx, actorId, 'friend_reward_paid_late', 'friend_reward', id, {
      from: r.status,
      settledOn: input.settledOn,
      goneOn: late.goneOn,
      reason: input.reason,
      madeAnyway: before ? null : input.madeAnyway,
      approval: ended,
      decisionBefore: r.decisionNote,
    });
    await syncRewardTask(tx, id, actorId);
    await flagClaimsOfFriend(tx, r.friendUserId);
  });
}

/** Whether the referrer pays it back; that happens outside the platform. */
export const decideRecovery = (
  id: string,
  input: { decision: 'get_back' | 'keep'; note: string },
  actorId: string
) =>
  change(
    id,
    actorId,
    `friend_reward_${input.decision}`,
    input.note,
    (r) =>
      r.recovery === 'open'
        ? null
        : 'There is nothing to decide on this reward.',
    {
      recovery: input.decision,
      recoveryNote: input.note,
      recoveryBy: actorId,
      recoveryAt: new Date(),
    }
  );

// ---------------------------------------------------------- introductions

/** An undecided reward of this person follows a corrected introduction. */
async function refreshFriend(
  tx: Executor,
  friendUserId: string | null,
  actorId: string
): Promise<void> {
  if (!friendUserId) return;
  const [r]: FriendReward[] = await tx
    .select()
    .from(friendRewards)
    .where(eq(friendRewards.friendUserId, friendUserId))
    .for('update');
  if (r && isOpenReward(r.status)) await refresh(tx, r, actorId);
}

const REFUSED = {
  unknown_code: 'There is no client account with the address of the referrer.',
  self: 'Nobody can refer themself.',
  existing_client: 'This person had ordered before that day.',
} as const;

/** An introduction by e-mail or phone, or one the site missed. */
export async function recordByStaff(
  input: {
    referrerEmail: string;
    friendEmail: string;
    introducedOn: string;
    note: string;
  },
  actorId: string
): Promise<{ id: string }> {
  if (
    !isIsoDate(input.introducedOn) ||
    input.introducedOn > todayBerlin(new Date())
  )
    throw new FriendReferralError('Enter the day of the introduction', 400);
  return db.transaction(async (tx) => {
    const [referrer] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        eq(sql`lower(${users.email})`, input.referrerEmail.trim().toLowerCase())
      );
    if (!referrer) throw new FriendReferralError(REFUSED.unknown_code, 404);
    const introducedAt = new Date(`${input.introducedOn}T00:00:00Z`);
    const { outcome, row } = await addIntroduction(tx, {
      referrerId: referrer.id,
      email: input.friendEmail,
      entry: 'staff',
      introducedAt,
      dayOnly: true,
      note: input.note,
      createdBy: actorId,
    });
    if (outcome in REFUSED)
      throw new FriendReferralError(REFUSED[outcome as keyof typeof REFUSED]);
    if (!row) throw new Error('Friend referral not stored');
    if (outcome === 'already_recorded') {
      if (!row.voidedAt && row.confirmedAt)
        throw new FriendReferralError(
          `This introduction is on file since ${todayBerlin(row.introducedAt)}.`
        );
      // Withdrawn before, or never confirmed by the person: staff vouch for
      // it, with the day given now.
      await tx
        .update(friendReferrals)
        .set({
          entry: 'staff',
          introducedAt,
          dayOnly: true,
          note: input.note,
          createdBy: actorId,
          confirmedAt: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        })
        .where(eq(friendReferrals.id, row.id));
      await confirmIntroduction(tx, row.id);
    }
    await audit(
      tx,
      actorId,
      'friend_referral_recorded',
      'friend_referral',
      row.id,
      {
        introducedOn: input.introducedOn,
        note: input.note,
        before:
          outcome === 'already_recorded'
            ? {
                introducedAt: row.introducedAt.toISOString(),
                voidReason: row.voidReason,
              }
            : null,
      }
    );
    await refreshFriend(tx, row.friendUserId, actorId);
    return { id: row.id };
  });
}

export async function voidIntroduction(
  id: string,
  reason: string,
  actorId: string,
  exec: Executor = db
): Promise<void> {
  await exec.transaction(async (tx: Executor) => {
    const [row] = await tx
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.id, id))
      .for('update');
    if (!row) throw new FriendReferralError('Introduction not found', 404);
    if (row.voidedAt)
      throw new FriendReferralError('This introduction was withdrawn already.');
    const [paid] = await tx
      .select({ id: friendRewards.id })
      .from(friendRewards)
      .where(
        and(
          eq(friendRewards.referralId, id),
          eq(friendRewards.status, 'approved')
        )
      );
    if (paid)
      throw new FriendReferralError(
        'A reward was approved for this introduction. Take the approval back first; once it is paid, the introduction stays.'
      );
    await tx
      .update(friendReferrals)
      .set({ voidedAt: new Date(), voidedBy: actorId, voidReason: reason })
      .where(eq(friendReferrals.id, id));
    await audit(
      tx,
      actorId,
      'friend_referral_withdrawn',
      'friend_referral',
      id,
      { reason, introducedAt: row.introducedAt.toISOString() }
    );
    await refreshFriend(tx, row.friendUserId, actorId);
  });
}

/**
 * Anybody who works on the case reports a conflict. It holds the reward,
 * the one there is or a later one, and nothing else.
 */
export async function reportConflict(
  claimId: string,
  note: string,
  actorId: string
): Promise<void> {
  await db.transaction(async (tx) => {
    const [claim] = await tx
      .select({ userId: claimsTable.userId })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    if (!claim) throw new FriendReferralError('Claim not found', 404);
    const live = (await introductionsOf(tx, claim.userId)).filter(
      (i: { voidedAt: Date | null }) => !i.voidedAt
    );
    if (!live.length)
      throw new FriendReferralError(
        'No friend introduced this client, so there is nothing to hold.'
      );
    const [r] = await tx
      .select({ status: friendRewards.status })
      .from(friendRewards)
      .where(eq(friendRewards.friendUserId, claim.userId))
      .for('update');
    if (r && !isOpenReward(r.status))
      throw new FriendReferralError(
        'A manager decided on this reward already. Please talk to them.'
      );
    const now = new Date();
    for (const i of live) {
      await tx
        .update(friendReferrals)
        .set({ conflictNote: note, conflictBy: actorId, conflictAt: now })
        .where(eq(friendReferrals.id, i.id));
      await audit(
        tx,
        actorId,
        'friend_referral_conflict',
        'friend_referral',
        i.id,
        { claimId, note, before: i.conflictNote }
      );
    }
    await refreshFriend(tx, claim.userId, actorId);
  });
}
