import {
  date,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { shared, users } from './shared';
import { claimsTable } from './claims';
import { lawFirmLetters } from './law-firm-letters';

/**
 * Questions to an authorised reviewer about a GPR claim, and advice from
 * outside the platform recorded as an internal decision (migration 0074,
 * handover v1.2 ch. 02 "Internal advice"). Written through
 * services/staff-tasks/internal-reviews.ts only.
 */
export const internalReviews = shared.table(
  'internal_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    // The DRV letter it was asked from, if any.
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    // open | answered: a request; recorded: an internal decision (no task).
    state: varchar('state', { length: 10 })
      .notNull()
      .$type<'open' | 'answered' | 'recorded'>(),
    // Always set on a request, optional on a decision.
    question: text('question'),
    passage: text('passage'),
    // Who asked, or who recorded the decision.
    requestedBy: uuid('requested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Chosen when it was asked; who has it now is the owner of the task.
    reviewerId: uuid('reviewer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Decisions: who gave the advice, when and how.
    adviceFrom: varchar('advice_from', { length: 200 }),
    adviceOn: date('advice_on'),
    adviceChannel: varchar('advice_channel', { length: 20 }),
    // One record per submitted form.
    requestKey: varchar('request_key', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    requestKeyUq: uniqueIndex('internal_reviews_request_key_uq').on(
      t.requestKey
    ),
    claimIdx: index('internal_reviews_claim_idx').on(t.claimId, t.createdAt),
    letterIdx: index('internal_reviews_letter_idx').on(t.letterId),
  })
);

/** Append-only: the first row is the answer, later ones correct it. */
export const internalReviewAnswers = shared.table(
  'internal_review_answers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => internalReviews.id, { onDelete: 'cascade' }),
    answer: text('answer').notNull(),
    answeredBy: uuid('answered_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    reviewIdx: index('internal_review_answers_review_idx').on(
      t.reviewId,
      t.createdAt
    ),
  })
);

export type InternalReviewRow = typeof internalReviews.$inferSelect;
export type InternalReviewAnswerRow = typeof internalReviewAnswers.$inferSelect;
