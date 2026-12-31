import {
  boolean,
  date,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { claimFilings } from './claim-filings';
import { claims, claimsTable } from './claims';
import { drvRejections } from './drv-rejections';
import { users } from './shared';

export const REFILING_CHANGES = ['none', 'insured_abroad', 'other'] as const;
export type RefilingChange = (typeof REFILING_CHANGES)[number];

/**
 * A second application in preparation, one per rejection (migration 0121,
 * launch handover ch. 06). The dates and the owner of the plan stay in the
 * rejection record (`resubmit_from`, `next_date`, `owner_id`). Nothing here
 * is a filing: that is a row in claim_filings, on the real dispatch only.
 */
export const claimRefilings = claims.table(
  'claim_refilings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    rejectionId: uuid('rejection_id')
      .notNull()
      .references(() => drvRejections.id, { onDelete: 'cascade' }),
    version: integer('version').notNull().default(1),
    state: varchar('state', { length: 20 })
      .$type<'preparing' | 'released' | 'filed'>()
      .notNull()
      .default('preparing'),
    contactedOn: date('contacted_on'),
    contactChannel: varchar('contact_channel', { length: 20 }),
    /** What the client really said. */
    contactAnswers: text('contact_answers'),
    changes: varchar('changes', { length: 20 }).$type<RefilingChange>(),
    /** The DRV asked to declare renewed compulsory insurance. */
    declarationRequested: boolean('declaration_requested'),
    contactBy: uuid('contact_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** A manager looked at the answers: the application can go out again. */
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewNote: text('review_note'),
    /** Enclosures of the short letter. */
    documentIds: uuid('document_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Why the whole first pack goes along; null: it does not. */
    fullPackReason: text('full_pack_reason'),
    /** As released. */
    letterText: text('letter_text'),
    contents: jsonb('contents').$type<string[]>(),
    packS3Key: varchar('pack_s3_key', { length: 500 }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedBy: uuid('released_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
    filingId: uuid('filing_id').references(() => claimFilings.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    rejectionUq: uniqueIndex('claim_refilings_rejection_uq').on(t.rejectionId),
    releasedUq: uniqueIndex('claim_refilings_released_uq')
      .on(t.claimId)
      .where(sql`state = 'released'`),
  })
);
export type ClaimRefilingRow = typeof claimRefilings.$inferSelect;
