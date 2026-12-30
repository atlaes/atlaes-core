import { timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Migration 0098: reminder e-mails sent, one per claim and kind. */
export const clientReminderSends = claims.table(
  'client_reminder_sends',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 40 }).notNull(),
    activityAt: at('activity_at'),
    copyVersion: varchar('copy_version', { length: 40 }),
    sentAt: at('sent_at').notNull().defaultNow(),
  },
  (t) => ({
    once: uniqueIndex('client_reminder_sends_claim_kind_unique').on(
      t.claimId,
      t.kind
    ),
  })
);

/** Paused by staff while they are in contact, per application. */
export const clientReminderPauses = claims.table('client_reminder_pauses', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  pausedAt: at('paused_at'),
  resumedAt: at('resumed_at'),
  changedBy: uuid('changed_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: at('created_at').notNull().defaultNow(),
});

/**
 * The stop link, one per person: a stop also counts for applications begun
 * later, and stays when the application is deleted.
 */
export const clientReminderStops = claims.table(
  'client_reminder_stops',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    stopToken: varchar('stop_token', { length: 64 }).notNull(),
    stoppedAt: at('stopped_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    token: uniqueIndex('client_reminder_stops_token_unique').on(t.stopToken),
  })
);
