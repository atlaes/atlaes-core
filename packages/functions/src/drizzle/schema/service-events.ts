import {
  bigint,
  index,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claimsTable } from './claims';
import { shared, users } from './shared';

/**
 * Service and referral events (migration 0092, handover v1.2 ch. 10
 * "Capture from launch, report after launch"). Codes, ids, dates and
 * amounts only. Written through services/service-events.ts, which holds
 * the names and what each field means. Rows are only added.
 */
export const serviceEvents = shared.table(
  'service_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    event: varchar('event', { length: 40 }).notNull(),
    dedupeKey: varchar('dedupe_key', { length: 250 }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    service: varchar('service', { length: 30 }),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    originService: varchar('origin_service', { length: 30 }),
    originClaimId: uuid('origin_claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    route: varchar('route', { length: 10 }),
    source: varchar('source', { length: 60 }).notNull(),
    result: varchar('result', { length: 40 }),
    amountCents: bigint('amount_cents', { mode: 'number' }),
    currency: varchar('currency', { length: 3 }),
    reference: varchar('reference', { length: 100 }),
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    dedupeUq: uniqueIndex('service_events_dedupe_uq').on(t.dedupeKey),
    userIdx: index('service_events_user_idx').on(t.userId, t.occurredAt),
    eventIdx: index('service_events_event_idx').on(t.event, t.occurredAt),
    claimIdx: index('service_events_claim_idx').on(t.claimId),
    originClaimIdx: index('service_events_origin_claim_idx').on(
      t.originClaimId
    ),
  })
);
