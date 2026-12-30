import { sql } from 'drizzle-orm';
import { text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * A manager gave case managers their ordinary access to one closed claim
 * back (migration 0069); it counts until `endedAt` is set. Read through
 * services/closed-cases only.
 */
export const closedCaseAccess = claims.table(
  'closed_case_access',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    grantedBy: uuid('granted_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    grantedAt: timestamp('granted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedBy: uuid('ended_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    activeUq: uniqueIndex('closed_case_access_active_uq')
      .on(t.claimId)
      .where(sql`${t.endedAt} is null`),
  })
);
