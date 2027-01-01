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
import { claimsTable } from './claims';
import { retentionBatchItems } from './privacy';
import { shared, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const person = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/** One row at most. No row, or a switch false: nothing of it is deleted. */
export const retentionSettings = shared.table('retention_settings', {
  id: smallint('id').primaryKey().default(1),
  liveDeletion: boolean('live_deletion').notNull().default(false),
  liveDeletionChangedAt: at('live_deletion_changed_at'),
  liveDeletionChangedBy: person('live_deletion_changed_by'),
  liveDeletionReason: text('live_deletion_reason'),
  testDataDeletion: boolean('test_data_deletion').notNull().default(false),
  testDataDeletionChangedAt: at('test_data_deletion_changed_at'),
  testDataDeletionChangedBy: person('test_data_deletion_changed_by'),
  testDataDeletionReason: text('test_data_deletion_reason'),
  /** First day for notices to inactive accounts; null: none is sent. */
  noticesStartOn: date('notices_start_on'),
});

export type DeletionResult = 'deleted' | 'skipped' | 'failed';
/** Each has a switch of its own. */
export type DeletionKind = 'retention' | 'test_data';

/** One claim or account that the test-data tool removed. */
export interface RemovedSubject {
  type: 'claim' | 'account';
  id: string;
  /** The test address of the account; others are never removed. */
  address: string;
}
/** That the client was told before the account went. */
export interface NoticeProof {
  /** `informed`: staff told the client another way. */
  how: 'sent' | 'informed';
  /** The day the client was told. */
  toldOn: string | null;
  /** The day of the deletion that was named. */
  deleteOn: string | null;
}

/**
 * What was deleted: counts per table and reason codes, no personal data.
 * One row per approved item, or per removal of test data; that one also
 * names the test claims and accounts.
 */
export const retentionDeletions = shared.table(
  'retention_deletions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: varchar('kind', { length: 10 }).$type<DeletionKind>().notNull(),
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
    /** `test_data` only. */
    subjects: jsonb('subjects').$type<RemovedSubject[]>().notNull().default([]),
    /** Accounts only; the notice itself goes with the account. */
    notice: jsonb('notice').$type<NoticeProof>(),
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

/**
 * A manager recorded that a second application is not pursued any more, so
 * that it stops protecting its claim (services/privacy/given-up.ts). Counts
 * for what was planned, prepared or filed before `createdAt`.
 */
export const retentionGivenUp = shared.table(
  'retention_given_up',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    givenUpOn: date('given_up_on').notNull(),
    /** What shows it. */
    evidence: text('evidence').notNull(),
    recordedBy: person('recorded_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    withdrawnAt: at('withdrawn_at'),
    withdrawnBy: person('withdrawn_by'),
    withdrawReason: text('withdraw_reason'),
  },
  (t) => ({
    claimIdx: index('retention_given_up_claim_idx').on(t.claimId, t.createdAt),
  })
);
export type RetentionGivenUpRow = typeof retentionGivenUp.$inferSelect;
export type RetentionNoticeRow = typeof retentionNotices.$inferSelect;
export type RetentionDeletionRow = typeof retentionDeletions.$inferSelect;
