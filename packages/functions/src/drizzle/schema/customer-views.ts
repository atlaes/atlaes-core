import {
  index,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * "View as customer" (migration 0132): one row per start, which is also the
 * access itself. Read and written through services/customer-view.ts only.
 */
export const customerViews = claims.table(
  'customer_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** The claim's client at the start; another one ends the view. */
    clientUserId: uuid('client_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    viewerId: uuid('viewer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** SHA-256 of the one-time code in the link. */
    codeHash: varchar('code_hash', { length: 64 }).notNull(),
    /** SHA-256 of the access; null until the link was opened. */
    tokenHash: varchar('token_hash', { length: 64 }),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    codeUq: uniqueIndex('customer_views_code_uq').on(t.codeHash),
    tokenUq: uniqueIndex('customer_views_token_uq').on(t.tokenHash),
    startedIdx: index('customer_views_started_idx').on(t.startedAt),
    claimIdx: index('customer_views_claim_idx').on(t.claimId),
  })
);
