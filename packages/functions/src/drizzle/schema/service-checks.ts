import {
  boolean,
  char,
  date,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { CheckOutcome, CheckScheme } from '../../utils/service-checks';
import { claims, claimsTable } from './claims';
import { documents, employers, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * A check of another German pension of a client (migration 0148, launch
 * task 129). One open check per person, employer and scheme; the client's
 * card and the staff task lead to the same row.
 */
export const serviceChecks = claims.table(
  'service_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The refund claim it was asked from. The check never changes it. */
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    employer: varchar('employer', { length: 255 }),
    /** The name folded, so that "Example GmbH" and "example gmbh" are one. */
    employerKey: varchar('employer_key', { length: 255 }).notNull().default(''),
    employerId: uuid('employer_id').references(() => employers.id, {
      onDelete: 'set null',
    }),
    scheme: varchar('scheme', { length: 20 })
      .notNull()
      .default('unknown')
      .$type<CheckScheme>(),
    requestedVia: varchar('requested_via', { length: 20 })
      .notNull()
      .$type<'account' | 'staff'>(),
    /** From when on the client may see it; null: only staff. */
    shownAt: at('shown_at'),
    /** Something new to look at since then; null: a finding answered it. */
    reviewSince: at('review_since'),
    nextAction: text('next_action'),
    nextActionOn: date('next_action_on'),
    /** Staff did what the refund decision made possible. */
    decisionFollowedUpAt: at('decision_followed_up_at'),
    /** The client pressed "Take the next step". No order. */
    nextStepWantedAt: at('next_step_wanted_at'),
    /** The claim of that service, once there is one. */
    linkedClaimId: uuid('linked_claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    closedAt: at('closed_at'),
    closedBy: staff('closed_by'),
    closeReason: text('close_reason'),
    createdBy: staff('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    openUq: uniqueIndex('service_checks_open_uq')
      .on(t.userId, t.employerKey, t.scheme)
      .where(sql`${t.closedAt} is null`),
    claimIdx: index('service_checks_claim_idx').on(t.claimId),
  })
);
export type ServiceCheckRow = typeof serviceChecks.$inferSelect;

/** What we found. The text is never changed; a new finding is added. */
export const serviceCheckFindings = claims.table(
  'service_check_findings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    checkId: uuid('check_id')
      .notNull()
      .references(() => serviceChecks.id, { onDelete: 'cascade' }),
    outcome: varchar('outcome', { length: 20 }).notNull().$type<CheckOutcome>(),
    /** The next step waits for a positive decision about the refund. */
    needsDecision: boolean('needs_decision').notNull().default(false),
    heading: varchar('heading', { length: 200 }).notNull(),
    body: text('body').notNull(),
    internalNote: text('internal_note'),
    /** Of the draft it was written from (utils/service-check-texts.ts). */
    textVersion: varchar('text_version', { length: 60 }).notNull(),
    publishedBy: staff('published_by'),
    publishedAt: at('published_at').notNull().defaultNow(),
    /** "Show to the client", while the setting was on; null: only staff. */
    shownAt: at('shown_at'),
  },
  (t) => ({
    checkIdx: index('service_check_findings_check_idx').on(
      t.checkId,
      t.publishedAt
    ),
  })
);
export type ServiceCheckFindingRow = typeof serviceCheckFindings.$inferSelect;

export const serviceCheckDocuments = claims.table(
  'service_check_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    checkId: uuid('check_id')
      .notNull()
      .references(() => serviceChecks.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    sha256: char('sha256', { length: 64 }).notNull(),
    addedBy: staff('added_by'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    fileUq: uniqueIndex('service_check_documents_file_uq').on(
      t.checkId,
      t.sha256
    ),
    documentIdx: index('service_check_documents_document_idx').on(t.documentId),
  })
);

export const serviceCheckEvents = claims.table(
  'service_check_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    checkId: uuid('check_id')
      .notNull()
      .references(() => serviceChecks.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 40 }).notNull(),
    note: text('note'),
    byClient: boolean('by_client').notNull().default(false),
    actorId: staff('actor_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    checkIdx: index('service_check_events_check_idx').on(
      t.checkId,
      t.createdAt
    ),
  })
);

export const serviceCardChoices = claims.table('service_card_choices', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  laterAt: at('later_at').notNull().defaultNow(),
});
