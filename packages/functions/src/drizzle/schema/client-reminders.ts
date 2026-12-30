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

/** Stopped by the client, or paused by staff. */
export const clientReminderChoices = claims.table(
  'client_reminder_choices',
  {
    claimId: uuid('claim_id')
      .primaryKey()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    stopToken: varchar('stop_token', { length: 64 }).notNull(),
    stoppedAt: at('stopped_at'),
    pausedAt: at('paused_at'),
    resumedAt: at('resumed_at'),
    changedBy: uuid('changed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    token: uniqueIndex('client_reminder_choices_token_unique').on(t.stopToken),
  })
);
