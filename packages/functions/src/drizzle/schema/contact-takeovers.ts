import { sql } from 'drizzle-orm';
import {
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * A person has the client contact of a case themselves (migration 0104,
 * services/client-updates/takeover.ts). One active row per case.
 */
export const contactTakeovers = claims.table(
  'contact_takeovers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // As the client reads them, also after the account changed.
    name: varchar('name', { length: 100 }).notNull(),
    role: varchar('role', { length: 60 }).notNull(),
    reason: text('reason').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: uuid('ended_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    endReason: text('end_reason'),
    // What the case goes back to.
    previousOwner: varchar('previous_owner', { length: 100 }),
    previousOwnerEmail: varchar('previous_owner_email', { length: 255 }),
    previousSignature: text('previous_signature'),
  },
  (t) => ({
    activeUq: uniqueIndex('contact_takeovers_active_uq')
      .on(t.claimId)
      .where(sql`${t.endedAt} is null`),
    claimIdx: index('contact_takeovers_claim_idx').on(t.claimId, t.startedAt),
  })
);
