import {
  boolean,
  index,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * The order of a GPR refund service (migration 0082): one row per claim,
 * written when the client presses "Order refund service with obligation to
 * pay". Never changed afterwards. Read and written through services/orders.
 */
export const refundOrders = claims.table(
  'refund_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull(),
    termsVersion: varchar('terms_version', { length: 40 }),
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    termsAcceptedIp: varchar('terms_accepted_ip', { length: 45 }),
    /**
     * Version ids of the wording the client saw (order-copy.ts in apps/gpr):
     * the Service Terms tick, and the pension-consequences sentence. NULL:
     * from before the order step.
     */
    termsTextVersion: varchar('terms_text_version', { length: 40 }),
    consequencesTextVersion: varchar('consequences_text_version', {
      length: 40,
    }),
    /** "Start work before the 14-day withdrawal period ends"; NULL: never asked. */
    earlyStart: boolean('early_start'),
    /** 'client'; 'backfill' for submissions from before migration 0082. */
    source: varchar('source', { length: 20 }).notNull().default('client'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimUq: uniqueIndex('refund_orders_claim_uq').on(t.claimId),
    userIdx: index('refund_orders_user_idx').on(t.userId),
    placedIdx: index('refund_orders_placed_idx').on(t.placedAt),
  })
);

export type RefundOrder = typeof refundOrders.$inferSelect;
