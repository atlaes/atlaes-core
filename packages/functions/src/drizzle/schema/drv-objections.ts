import {
  date,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { ObjectionOutcome, ReviewDecision } from '../../utils/objections';
import { claims } from './claims';
import { drvRejections } from './drv-rejections';
import { users } from './shared';

export type ObjectionState =
  /** The client agreed; nothing has been filed. */
  | 'preparing'
  /** The rejection says "objection submitted"; no outcome yet. */
  | 'pending'
  | 'resolved'
  /** The entry "objection submitted" was taken back. */
  | 'cancelled';

/**
 * What follows an objection against a rejection (migration 0122, launch
 * handover ch. 06): the client's agreement, the updates while it is
 * pending, the one review after six months and the outcome. That it was
 * filed, when, and the proof stay on the rejection (`disposition`), the
 * only place where that is said; `filedOn` here follows it. The claim is
 * the rejection's, which can move with its letter. One row per rejection.
 */
export const drvObjections = claims.table(
  'drv_objections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rejectionId: uuid('rejection_id')
      .notNull()
      .references(() => drvRejections.id, { onDelete: 'cascade' }),
    state: varchar('state', { length: 20 }).notNull().$type<ObjectionState>(),
    /** Goes up with every change by a person; a stale page is refused. */
    version: integer('version').notNull().default(1),

    /** The client agreed on this day, to this, at these costs. */
    agreedOn: date('agreed_on'),
    agreementScope: text('agreement_scope'),
    agreementCosts: text('agreement_costs'),
    agreementBy: uuid('agreement_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    agreementAt: timestamp('agreement_at', { withTimezone: true }),

    filedOn: date('filed_on'),
    /** From here on updates are prepared and the review is watched. */
    startedAt: timestamp('started_at', { withTimezone: true }),

    /** Set once: the review task is never opened a second time. */
    reviewOpenedAt: timestamp('review_opened_at', { withTimezone: true }),
    reviewDecision: varchar('review_decision', {
      length: 20,
    }).$type<ReviewDecision>(),
    reviewNote: text('review_note'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),

    outcome: varchar('outcome', { length: 20 }).$type<ObjectionOutcome>(),
    outcomeOn: date('outcome_on'),
    outcomeNote: text('outcome_note'),
    outcomeBy: uuid('outcome_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    outcomeAt: timestamp('outcome_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    rejectionUq: uniqueIndex('drv_objections_rejection_uq').on(t.rejectionId),
    stateIdx: index('drv_objections_state_idx').on(t.state),
  })
);
export type DrvObjectionRow = typeof drvObjections.$inferSelect;
