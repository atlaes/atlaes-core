import {
  boolean,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  EndedApproval,
  FriendEntry,
  FriendRewardStatus,
  HoldReason,
  Recovery,
} from '../../utils/friend-referral-rules';
import { claimsTable } from './claims';
import { payoutReleases } from './payout';
import { shared, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * A client who refers friends (migration 0151): the code of their personal
 * link and which account a reward goes to. That account is only named by the
 * payment instruction the client signed; no account number is kept here.
 */
export const friendCodes = shared.table('friend_codes', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  code: varchar('code', { length: 12 }).notNull().unique(),
  bankReleaseId: uuid('bank_release_id').references(() => payoutReleases.id, {
    onDelete: 'set null',
  }),
  /** The version the client looked at; a newer one is not used silently. */
  bankVersion: integer('bank_version'),
  /** "Another account": staff ask for it outside the platform. */
  bankOther: boolean('bank_other').notNull().default(false),
  bankChosenAt: at('bank_chosen_at'),
  createdAt: at('created_at').notNull().defaultNow(),
});

/**
 * One client introduced one person, with the first date. Several clients can
 * introduce the same person: every one is kept, the first valid one counts.
 */
export const friendReferrals = shared.table(
  'friend_referrals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    referrerId: uuid('referrer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** In lower case, as given when the code was used. */
    friendEmail: varchar('friend_email', { length: 255 }).notNull(),
    friendUserId: uuid('friend_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    entry: varchar('entry', { length: 12 }).$type<FriendEntry>().notNull(),
    introducedAt: at('introduced_at').notNull(),
    /** Entered by staff: the day is known, the time is not. */
    dayOnly: boolean('day_only').notNull().default(false),
    /**
     * The person themself used the code in their account, or staff vouched
     * for it. Null: only their address was given; it claims nothing.
     */
    confirmedAt: at('confirmed_at'),
    /** What staff base an introduction on. */
    note: text('note'),
    createdBy: staff('created_by'),
    /** A conflict somebody of the team reported; a manager decides. */
    conflictNote: text('conflict_note'),
    conflictBy: staff('conflict_by'),
    conflictAt: at('conflict_at'),
    voidedAt: at('voided_at'),
    voidedBy: staff('voided_by'),
    voidReason: text('void_reason'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    pair: uniqueIndex('friend_referrals_pair_uq').on(
      t.referrerId,
      t.friendEmail
    ),
    email: index('friend_referrals_email_idx').on(t.friendEmail),
    friend: index('friend_referrals_friend_idx').on(t.friendUserId),
  })
);
export type FriendReferral = typeof friendReferrals.$inferSelect;

/**
 * The reward for one referred person, never a second one. A manager decides;
 * nothing here pays, invoices or writes to anyone.
 */
export const friendRewards = shared.table(
  'friend_rewards',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    referralId: uuid('referral_id').references(() => friendReferrals.id, {
      onDelete: 'set null',
    }),
    referrerId: uuid('referrer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    friendUserId: uuid('friend_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    /** The terms on the day it was earned. */
    amountCents: integer('amount_cents').notNull(),
    minRefundCents: integer('min_refund_cents').notNull(),
    refundCents: integer('refund_cents').notNull(),
    status: varchar('status', { length: 10 })
      .$type<FriendRewardStatus>()
      .notNull(),
    holdReasons: jsonb('hold_reasons')
      .$type<HoldReason[]>()
      .notNull()
      .default([]),
    earnedAt: at('earned_at').notNull().defaultNow(),
    decidedAt: at('decided_at'),
    decidedBy: staff('decided_by'),
    decisionNote: text('decision_note'),
    /** The credit note and the transfer were done outside the platform. */
    settledOn: varchar('settled_on', { length: 10 }),
    settledBy: staff('settled_by'),
    settledNote: text('settled_note'),
    /**
     * The last approval, once it ended before the payment was recorded. A
     * transfer that was made under it can still be recorded.
     */
    endedApproval: jsonb('ended_approval').$type<EndedApproval>(),
    /** Paid, and the refund is gone: does the referrer pay it back? */
    recovery: varchar('recovery', { length: 10 }).$type<Recovery>(),
    recoveryNote: text('recovery_note'),
    recoveryBy: staff('recovery_by'),
    recoveryAt: at('recovery_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    friend: uniqueIndex('friend_rewards_friend_uq').on(t.friendUserId),
    claim: uniqueIndex('friend_rewards_claim_uq').on(t.claimId),
    referrer: index('friend_rewards_referrer_idx').on(t.referrerId),
  })
);
export type FriendReward = typeof friendRewards.$inferSelect;
