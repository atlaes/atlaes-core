import {
  index,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { documents, users } from './shared';

/**
 * Applications prepared by hand because the claim needs another form than
 * the V0901 (migration 0164, services/manual-application). Rows are only
 * added; the newest of a claim counts, while the claim still says what it
 * said then.
 */
export const manualApplications = claims.table(
  'manual_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    outcome: varchar('outcome', { length: 20 })
      .$type<'by_hand' | 'ordinary_form' | 'taken_back'>()
      .notNull(),
    /** by_hand: what the cover letter calls the form, as "E5816". */
    formName: varchar('form_name', { length: 40 }),
    reason: text('reason').notNull(),
    /** by_hand: the finished form. */
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** The form is another one on the other route. */
    route: varchar('route', { length: 20 }).notNull(),
    /** Fingerprints of the details it was made from, by field. */
    content: jsonb('content').$type<Record<string, string>>().notNull(),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('manual_applications_claim_idx').on(
      t.claimId,
      t.recordedAt
    ),
  })
);

export type ManualApplicationRow = typeof manualApplications.$inferSelect;
