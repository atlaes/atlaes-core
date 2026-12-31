/**
 * Optional e-mails (launch handover ch. 10, migrations 0135 and 0136).
 * Written through services/contact-history only.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  ContactChoice,
  OptionalEmailKind,
} from '../../services/contact-history/rules';
import { claims, claimsTable } from './claims';
import { users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What a client said, for all their claims. Only added; the newest counts. */
export const optionalContactChoices = claims.table(
  'optional_contact_choices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    choice: varchar('choice', { length: 12 }).$type<ContactChoice>().notNull(),
    /** Where it was said: a code such as `staff` or `email_link`. */
    source: varchar('source', { length: 30 }).notNull(),
    /** The wording the client agreed to; required with `given`. */
    textVersion: varchar('text_version', { length: 60 }),
    note: text('note'),
    /** The staff member who recorded it; null: the client. */
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    userIdx: index('optional_contact_choices_user_idx').on(
      t.userId,
      t.createdAt
    ),
    textChk: check(
      'optional_contact_choices_text_chk',
      sql`${t.choice} <> 'given' OR ${t.textVersion} IS NOT NULL`
    ),
  })
);

export const optionalEmails = claims.table(
  'optional_emails',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    kind: varchar('kind', { length: 30 }).$type<OptionalEmailKind>().notNull(),
    /** One e-mail per occasion, e.g. `referral:<claim id>`. */
    dedupeKey: varchar('dedupe_key', { length: 200 }).notNull(),
    /** The first due date; never changed. */
    dueOn: date('due_on').notNull(),
    /** Later than `dueOn` only with a `movedReason`. */
    plannedOn: date('planned_on').notNull(),
    movedReason: varchar('moved_reason', { length: 20 }).$type<'spacing'>(),
    status: varchar('status', { length: 10 })
      .$type<'planned' | 'sending' | 'sent' | 'cancelled'>()
      .notNull()
      .default('planned'),
    cancelReason: varchar('cancel_reason', { length: 200 }),
    /** The permission it was sent under. */
    permissionId: uuid('permission_id').references(
      () => optionalContactChoices.id,
      { onDelete: 'set null' }
    ),
    textVersion: varchar('text_version', { length: 60 }),
    attempts: integer('attempts').notNull().default(0),
    /** Left standing: nobody knows whether it went out. Never repeated. */
    sendingAt: at('sending_at'),
    sentAt: at('sent_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    dedupeUq: uniqueIndex('optional_emails_dedupe_uq').on(t.dedupeKey),
    userIdx: index('optional_emails_user_idx').on(t.userId, t.status),
  })
);
export type OptionalEmailRow = typeof optionalEmails.$inferSelect;
