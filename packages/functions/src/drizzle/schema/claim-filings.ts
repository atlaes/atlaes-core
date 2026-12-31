import {
  date,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { claims, claimsTable } from './claims';
import { documents, users } from './shared';

/**
 * One row per application that really went to the pension office (migration
 * 0120, launch handover ch. 06): never for a plan, a draft or a release.
 * Read and written through services/filings only: while a claim has one
 * filing, the claim itself is the source and row 1 its copy; from the
 * second filing on, the rows are the history and are only corrected by
 * hand.
 */
export const claimFilings = claims.table(
  'claim_filings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** 1 = the first application. */
    number: integer('number').notNull(),
    /** The day it was posted or sent. */
    filedOn: date('filed_on').notNull(),
    /** law_firm or direct; null: not known (an old case). */
    route: varchar('route', { length: 20 }),
    channel: varchar('channel', { length: 40 }),
    /** The reference it went out under. */
    reference: varchar('reference', { length: 100 }),
    packS3Key: varchar('pack_s3_key', { length: 500 }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
    evidenceDocumentId: uuid('evidence_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    evidenceNote: text('evidence_note'),
    /** The rejections (drv_rejections) this filing came after. */
    answeredRejections: uuid('answered_rejections')
      .array()
      .notNull()
      .default(sql`'{}'`),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    numberUq: uniqueIndex('claim_filings_claim_number_uq').on(
      t.claimId,
      t.number
    ),
  })
);
export type ClaimFilingRow = typeof claimFilings.$inferSelect;
