import {
  bigserial,
  date,
  index,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * Answers of the ATLAES check (migration 0105), one row per answer; only
 * added. Read and written through services/claim-checks.ts.
 */
export const reviewChecks = claims.table(
  'review_checks',
  {
    /** In the order the answers were given. */
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** A key of claim-check-rules, 'a1002_certified_on' or 'approval'. */
    item: varchar('item', { length: 40 }).notNull(),
    answer: varchar('answer', { length: 10 })
      .$type<'ok' | 'not_ok' | 'cleared'>()
      .notNull(),
    note: text('note'),
    /** Item 'a1002_certified_on': the date the office wrote on the form. */
    certifiedOn: date('certified_on'),
    /** Ids of the files the answer was given for. */
    documentVersion: text('document_version').notNull(),
    answeredBy: uuid('answered_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    answeredAt: timestamp('answered_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    claimItemIdx: index('review_checks_claim_item_idx').on(
      t.claimId,
      t.item,
      t.id
    ),
  })
);

export type ReviewCheckRow = typeof reviewChecks.$inferSelect;
