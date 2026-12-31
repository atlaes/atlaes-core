import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { retentionBatchItems } from './privacy';
import { shared, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const person = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/** One row at most. No row, or `live_deletion` false: nothing is deleted. */
export const retentionSettings = shared.table('retention_settings', {
  id: smallint('id').primaryKey().default(1),
  liveDeletion: boolean('live_deletion').notNull().default(false),
  liveDeletionChangedAt: at('live_deletion_changed_at'),
  liveDeletionChangedBy: person('live_deletion_changed_by'),
  liveDeletionReason: text('live_deletion_reason'),
  /** First day for notices to inactive accounts; null: none is sent. */
  noticesStartOn: date('notices_start_on'),
});

export type DeletionResult = 'deleted' | 'skipped' | 'failed';

/**
 * What was deleted: counts per table and reason codes, no personal data.
 * One row per approved item, or per removal of test data.
 */
export const retentionDeletions = shared.table(
  'retention_deletions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: varchar('kind', { length: 10 })
      .$type<'retention' | 'test_data'>()
      .notNull(),
    batchId: uuid('batch_id'),
    itemId: uuid('item_id'),
    class: varchar('class', { length: 40 }),
    result: varchar('result', { length: 10 }).$type<DeletionResult>().notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
    counts: jsonb('counts')
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    files: integer('files').notNull().default(0),
    attempts: integer('attempts').notNull().default(1),
    actorId: person('actor_id'),
    attemptedAt: at('attempted_at').notNull().defaultNow(),
    deletedAt: at('deleted_at'),
  },
  (t) => ({
    itemUq: uniqueIndex('retention_deletions_item_uq').on(t.itemId),
    batchIdx: index('retention_deletions_batch_idx').on(t.batchId),
  })
);

/** Files of deleted rows; the key is cleared once the file is gone. */
export const retentionFiles = shared.table(
  'retention_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    deletionId: uuid('deletion_id')
      .notNull()
      .references(() => retentionDeletions.id, { onDelete: 'restrict' }),
    objectKey: varchar('object_key', { length: 1000 }),
    attempts: integer('attempts').notNull().default(0),
    lastError: varchar('last_error', { length: 100 }),
    createdAt: at('created_at').notNull().defaultNow(),
    deletedAt: at('deleted_at'),
  },
  (t) => ({
    waitingIdx: index('retention_files_waiting_idx')
      .on(t.deletionId)
      .where(sql`${t.deletedAt} is null`),
  })
);

export type NoticeState = 'sending' | 'sent' | 'problem' | 'informed' | 'kept';
export type NoticeProblem = 'not_sent' | 'returned' | 'no_mail' | 'unknown';

/** The one e-mail before an inactive account is deleted, per approved item. */
export const retentionNotices = shared.table(
  'retention_notices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => retentionBatchItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: varchar('state', { length: 10 }).$type<NoticeState>().notNull(),
    problem: varchar('problem', { length: 20 }).$type<NoticeProblem>(),
    sentAt: at('sent_at'),
    /** The day named to the client; not deleted before. */
    deleteOn: date('delete_on'),
    handledBy: person('handled_by'),
    handledAt: at('handled_at'),
    note: text('note'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    itemUq: uniqueIndex('retention_notices_item_uq').on(t.itemId),
    userIdx: index('retention_notices_user_idx').on(t.userId),
  })
);
export type RetentionNoticeRow = typeof retentionNotices.$inferSelect;
export type RetentionDeletionRow = typeof retentionDeletions.$inferSelect;
