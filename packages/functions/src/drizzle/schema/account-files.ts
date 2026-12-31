import {
  char,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { documents, users } from './shared';

/**
 * Files staff put into the client's account (migration 0133, launch
 * handover ch. 02), one row per publication. The file is a claim document
 * with the role 'account_file' while the client sees it, and an earlier
 * version (claim_document_versions: who, when, why) once it is withdrawn or
 * replaced. Written through services/account-files only.
 */
export const accountFiles = claims.table(
  'account_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** The name the client reads. */
    title: varchar('title', { length: 120 }).notNull(),
    sha256: char('sha256', { length: 64 }).notNull(),
    /** Made by the form; the same one again publishes nothing. */
    requestKey: uuid('request_key').notNull(),
    /** The account address staff confirmed. */
    publishedTo: varchar('published_to', { length: 255 }).notNull(),
    publishedBy: uuid('published_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    publishedAt: timestamp('published_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    documentUq: uniqueIndex('account_files_document_uq').on(t.documentId),
    requestUq: uniqueIndex('account_files_request_uq').on(
      t.claimId,
      t.requestKey
    ),
  })
);

export type AccountFileRow = typeof accountFiles.$inferSelect;
