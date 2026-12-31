import {
  date,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { clientRequests } from './client-requests';
import { users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const day = (name: string) => date(name, { mode: 'string' });
const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });
const claim = () =>
  uuid('claim_id')
    .notNull()
    .references(() => claimsTable.id, { onDelete: 'cascade' });

/**
 * Migration 0113: one row per thing a client owes and is reminded of.
 * Written through services/client-reminders only.
 */
export const clientReminderItems = claims.table(
  'client_reminder_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: claim(),
    kind: varchar('kind', { length: 40 }).notNull(),
    subjectKey: varchar('subject_key', { length: 150 }).notNull(),
    requestId: uuid('request_id').references(() => clientRequests.id, {
      onDelete: 'cascade',
    }),
    label: varchar('label', { length: 200 }).notNull(),
    /** The day the client could first act on it. */
    dayZero: day('day_zero').notNull(),
    /** Not owed any more since. */
    inactiveSince: day('inactive_since'),
    expectedDate: day('expected_date'),
    moreTimeFirstOn: day('more_time_first_on'),
    pausedUntil: day('paused_until'),
    resumedOn: day('resumed_on'),
    changedBy: staff('changed_by'),
    helpAskedAt: at('help_asked_at'),
    helpMessage: text('help_message'),
    followUpAt: at('follow_up_at'),
    followUpDoneAt: at('follow_up_done_at'),
    followUpDoneBy: staff('follow_up_done_by'),
    followUpNote: text('follow_up_note'),
    /** Still owed on this day: the task opens again. */
    followUpAgainOn: day('follow_up_again_on'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    subject: uniqueIndex('client_reminder_items_subject_unique').on(
      t.claimId,
      t.kind,
      t.subjectKey
    ),
  })
);

/** One e-mail per claim, sequence and day; `sentAt` null: not confirmed. */
export const clientReminderMessages = claims.table(
  'client_reminder_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: claim(),
    kind: varchar('kind', { length: 40 }).notNull(),
    sentOn: day('sent_on').notNull(),
    variant: varchar('variant', { length: 40 }).notNull(),
    copyVersion: varchar('copy_version', { length: 40 }).notNull(),
    sentAt: at('sent_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    once: uniqueIndex('client_reminder_messages_day_unique').on(
      t.claimId,
      t.kind,
      t.sentOn
    ),
  })
);

/** The steps an e-mail used up, per item. */
export const clientReminderMessageItems = claims.table(
  'client_reminder_message_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => clientReminderMessages.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => clientReminderItems.id, { onDelete: 'cascade' }),
    stepKey: varchar('step_key', { length: 40 }).notNull(),
  },
  (t) => ({
    once: uniqueIndex('client_reminder_message_items_step_unique').on(
      t.itemId,
      t.stepKey
    ),
  })
);

/** Migration 0114: the client's own downloads of their prefilled form. */
export const clientFormDeliveries = claims.table(
  'client_form_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: claim(),
    form: varchar('form', { length: 20 }).notNull(),
    userId: staff('user_id'),
    /** Hash of what was printed on it. */
    fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
    issuedAt: at('issued_at').notNull().defaultNow(),
    /** The client's browser has received the file. */
    confirmedAt: at('confirmed_at'),
  },
  (t) => ({
    claimIdx: index('client_form_deliveries_claim_idx').on(
      t.claimId,
      t.form,
      t.issuedAt
    ),
  })
);

export type ReminderItemRow = typeof clientReminderItems.$inferSelect;
export type ReminderMessageRow = typeof clientReminderMessages.$inferSelect;
