import {
  date,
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
  InactiveDecision,
  ReviewState,
} from '../../utils/inactive-order-rules';
import { claims, claimsTable } from './claims';
import { users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const day = (name: string) => date(name, { mode: 'string' });
const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * The review of an order the client left unanswered (migration 0162): at
 * most one row per claim. Written through services/inactive-orders only. A
 * decision here is a record; it changes nothing on the claim.
 */
export const inactiveOrderReviews = claims.table(
  'inactive_order_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    state: varchar('state', { length: 12 })
      .notNull()
      .default('open')
      .$type<ReviewState>(),
    version: integer('version').notNull().default(1),
    owedSince: day('owed_since').notNull(),
    countedFrom: day('counted_from').notNull(),
    months: integer('months').notNull(),
    /** What was owed, for staff. */
    owed: jsonb('owed').notNull().default([]).$type<string[]>(),
    openedAt: at('opened_at').notNull().defaultNow(),
    /** Null: the daily job. */
    openedBy: staff('opened_by'),
    openedNote: text('opened_note'),
    closedAt: at('closed_at'),
    decision: varchar('decision', { length: 10 }).$type<InactiveDecision>(),
    reason: text('reason'),
    /** End only: the clause of the terms the manager relies on. */
    termsBasis: text('terms_basis'),
    effectiveOn: day('effective_on'),
    decidedBy: staff('decided_by'),
    decidedAt: at('decided_at'),
  },
  (t) => ({
    claimUq: uniqueIndex('inactive_order_reviews_claim_uq').on(t.claimId),
    stateIdx: index('inactive_order_reviews_state_idx').on(t.state),
  })
);

export type InactiveOrderReviewRow = typeof inactiveOrderReviews.$inferSelect;
