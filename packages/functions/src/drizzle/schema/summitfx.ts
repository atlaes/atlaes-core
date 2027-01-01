import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { payoutReleases } from './payout';
import { users } from './shared';

/**
 * Portal of the payment provider's operator (migration 0144, launch task
 * 114; services/summitfx-portal). No account number is stored here: the
 * signed instruction stays the only place for it.
 */

const at = (name: string) => timestamp(name, { withTimezone: true });
const user = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });
/**
 * The payout and the version of the payment instruction the record is
 * about. A replaced instruction leaves earlier records behind.
 */
const payout = () => ({
  id: uuid('id').defaultRandom().primaryKey(),
  claimId: uuid('claim_id')
    .notNull()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  releaseId: uuid('release_id')
    .notNull()
    .references(() => payoutReleases.id, { onDelete: 'cascade' }),
  instructionVersion: integer('instruction_version').notNull(),
});

/** Who may use the portal. Read on every request. */
export const summitfxOperators = claims.table(
  'summitfx_operators',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    active: boolean('active').notNull().default(true),
    invitedBy: user('invited_by'),
    /** Last invitation; sign-in links from before it stop working. */
    invitedAt: at('invited_at').notNull().defaultNow(),
    removedBy: user('removed_by'),
    removedAt: at('removed_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({ userUq: uniqueIndex('summitfx_operators_user_uq').on(t.userId) })
);
export type SummitfxOperator = typeof summitfxOperators.$inferSelect;

/** "Mark recipient as set up", once per instruction. */
export const summitfxSetups = claims.table(
  'summitfx_setups',
  {
    ...payout(),
    setUpBy: user('set_up_by'),
    setUpAt: at('set_up_at').notNull().defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('summitfx_setups_version_uq').on(
      t.releaseId,
      t.instructionVersion
    ),
  })
);
export type SummitfxSetup = typeof summitfxSetups.$inferSelect;

/** One booking of the whole amount; at most one in force per payout. */
export const summitfxBookings = claims.table(
  'summitfx_bookings',
  {
    ...payout(),
    bookedOn: date('booked_on').notNull(),
    totalEur: numeric('total_eur', { precision: 12, scale: 2 }).notNull(),
    bookedBy: user('booked_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    voidedAt: at('voided_at'),
    voidedBy: user('voided_by'),
    voidReason: text('void_reason'),
  },
  (t) => ({
    liveUq: uniqueIndex('summitfx_bookings_live_uq')
      .on(t.releaseId)
      .where(sql`${t.voidedAt} is null`),
  })
);
export type SummitfxBooking = typeof summitfxBookings.$inferSelect;

/**
 * The funding transfers a booking uses, as they were then. A transfer is
 * used once. No foreign key: a bank change removes the transfer line.
 */
export const summitfxAllocations = claims.table(
  'summitfx_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => summitfxBookings.id, { onDelete: 'cascade' }),
    payoutLineId: uuid('payout_line_id').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    paidOn: date('paid_on').notNull(),
    paidAt: at('paid_at'),
    /** False once its booking is void. */
    active: boolean('active').notNull().default(true),
  },
  (t) => ({
    liveUq: uniqueIndex('summitfx_allocations_live_uq')
      .on(t.payoutLineId)
      .where(sql`${t.active}`),
    bookingIdx: index('summitfx_allocations_booking_idx').on(t.bookingId),
  })
);
export type SummitfxAllocation = typeof summitfxAllocations.$inferSelect;

/**
 * What the operator confirmed as sent. The payout itself has the figures in
 * force (payout_releases.onward_*); this is the operator's own history.
 */
export const summitfxDispatches = claims.table(
  'summitfx_dispatches',
  {
    ...payout(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => summitfxBookings.id, { onDelete: 'cascade' }),
    amountEur: numeric('amount_eur', { precision: 12, scale: 2 }).notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    sentOn: date('sent_on').notNull(),
    expectedArrival: date('expected_arrival'),
    operatorId: user('operator_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    operatorIdx: index('summitfx_dispatches_operator_idx').on(
      t.operatorId,
      t.sentOn
    ),
    releaseIdx: index('summitfx_dispatches_release_idx').on(t.releaseId),
  })
);
export type SummitfxDispatch = typeof summitfxDispatches.$inferSelect;

/** "Details needed": the payout waits until customer service answered. */
export const summitfxQuestions = claims.table(
  'summitfx_questions',
  {
    ...payout(),
    message: text('message').notNull(),
    askedBy: user('asked_by'),
    askedAt: at('asked_at').notNull().defaultNow(),
    answer: text('answer'),
    resolvedBy: user('resolved_by'),
    resolvedAt: at('resolved_at'),
  },
  (t) => ({
    openUq: uniqueIndex('summitfx_questions_open_uq')
      .on(t.releaseId)
      .where(sql`${t.resolvedAt} is null`),
    releaseIdx: index('summitfx_questions_release_idx').on(
      t.releaseId,
      t.askedAt
    ),
  })
);
export type SummitfxQuestion = typeof summitfxQuestions.$inferSelect;
