import {
  date,
  index,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './shared';
import { claims, claimsTable } from './claims';
import { internalReviews } from './internal-reviews';

export type EligibilityKind =
  /** A case manager asked; `review_id` is the internal review. */
  | 'requested'
  | 'eligible'
  | 'eligible_later'
  | 'closed_ineligible'
  | 'closed_office_rejection'
  | 'reopened';

/**
 * Eligibility reviews after the order, closings and reopenings (migration
 * 0089, launch handover ch. 03). Append-only; written through
 * services/eligibility-decisions.ts only.
 */
export const eligibilityDecisions = claims.table(
  'eligibility_decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 30 }).notNull().$type<EligibilityKind>(),
    reason: text('reason').notNull(),
    // Reopened: what happens next; also a staff task.
    nextAction: text('next_action'),
    // Eligible later: the date given then. The one that counts is
    // claims.file_from.
    earliestFilingDate: date('earliest_filing_date'),
    // Closed: where the claim goes back to when it is reopened.
    previousStatus: varchar('previous_status', { length: 50 }),
    // Closed: what the law firm or the office already had.
    filingState: varchar('filing_state', { length: 20 }),
    reviewId: uuid('review_id').references(() => internalReviews.id, {
      onDelete: 'set null',
    }),
    decidedBy: uuid('decided_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('eligibility_decisions_claim_idx').on(
      t.claimId,
      t.createdAt
    ),
  })
);

export type EligibilityDecisionRow = typeof eligibilityDecisions.$inferSelect;
