import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  Activity,
  ClarificationScope,
  ClarificationState,
  ItemStatus,
  PeriodAnswer,
} from '../../services/clarifications/rules';
import type {
  A0111Answers,
  A0111Values,
} from '../../services/clarifications/a0111';
import { claims, claimsTable } from './claims';
import { clientRequests } from './client-requests';
import { lawFirmLetters } from './law-firm-letters';
import { letterActions } from './letter-actions';
import { documents, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const by = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * Kontenklärung (migration 0137, launch task 88): the pension office asks
 * about the client's insurance record while the refund claim goes on. The
 * claim itself, its state and its dates are never written from here.
 * Written through services/clarifications only.
 */
export const clarifications = claims.table(
  'clarifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    /** "Initiate Kontenklärung" on that letter. */
    letterActionId: uuid('letter_action_id').references(
      () => letterActions.id,
      { onDelete: 'set null' }
    ),
    /** What the client sees in the account; also reminders and deadline. */
    requestId: uuid('request_id').references(() => clientRequests.id, {
      onDelete: 'set null',
    }),
    scope: varchar('scope', { length: 20 })
      .notNull()
      .default('gaps')
      .$type<ClarificationScope>(),
    state: varchar('state', { length: 20 })
      .notNull()
      .default('internal_review')
      .$type<ClarificationState>(),
    /** The office wants its form A0111, not only a letter. */
    useA0111: boolean('use_a0111').notNull().default(false),
    a0111Answers: jsonb('a0111_answers')
      .notNull()
      .default({})
      .$type<A0111Answers>(),
    questionsStatus: varchar('questions_status', { length: 10 })
      .notNull()
      .default('open')
      .$type<ItemStatus>(),
    questionsReason: text('questions_reason'),
    /** The part of the insurance record the client sees. */
    excerptDocumentId: uuid('excerpt_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    /** Flags the client answered with "My answer is correct". */
    confirmedFlags: jsonb('confirmed_flags')
      .notNull()
      .default([])
      .$type<string[]>(),
    version: integer('version').notNull().default(1),
    createdBy: by('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    endedBy: by('ended_by'),
    endReason: text('end_reason'),
    /** The Feststellungsbescheid that ended it (migration 0139). */
    decisionLetterId: uuid('decision_letter_id').references(
      () => lawFirmLetters.id,
      { onDelete: 'set null' }
    ),
    /** As the client sees it in the account. */
    decisionDocumentId: uuid('decision_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    /** Internal. */
    decisionNote: text('decision_note'),
    /** What the client says is not right in it; open until settled. */
    discrepancyText: text('discrepancy_text'),
    discrepancyAt: at('discrepancy_at'),
    discrepancySettledAt: at('discrepancy_settled_at'),
  },
  (t) => ({
    claimIdx: index('clarifications_claim_idx').on(t.claimId, t.createdAt),
    activeUq: uniqueIndex('clarifications_active_uq')
      .on(t.claimId)
      .where(sql`${t.state} <> 'ended'`),
    requestIdx: index('clarifications_request_idx').on(t.requestId),
    actionIdx: index('clarifications_action_idx').on(t.letterActionId),
  })
);

/** Contribution periods of the insurance record, for the client to check. */
export const clarificationPeriods = claims.table(
  'clarification_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clarificationId: uuid('clarification_id')
      .notNull()
      .references(() => clarifications.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    /** As the record says it, e.g. the employer. */
    label: varchar('label', { length: 200 }),
    page: integer('page'),
    answer: varchar('answer', { length: 10 }).$type<PeriodAnswer>(),
    correctedFrom: varchar('corrected_from', { length: 10 }),
    correctedTo: varchar('corrected_to', { length: 10 }),
    comment: text('comment'),
    status: varchar('status', { length: 10 })
      .notNull()
      .default('open')
      .$type<ItemStatus>(),
    returnReason: text('return_reason'),
    germanText: text('german_text'),
    version: integer('version').notNull().default(1),
  },
  (t) => ({
    ofIdx: index('clarification_periods_of_idx').on(
      t.clarificationId,
      t.position
    ),
  })
);

/** Each period the office asks about, with the client's answer beside it. */
export const clarificationIntervals = claims.table(
  'clarification_intervals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clarificationId: uuid('clarification_id')
      .notNull()
      .references(() => clarifications.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    page: integer('page'),
    /** For the client, in English. */
    question: text('question'),
    /** A document staff ask for; stays visible until it is settled. */
    evidenceRequest: text('evidence_request'),
    activities: jsonb('activities').notNull().default([]).$type<Activity[]>(),
    explanation: text('explanation'),
    /** Only the explicit statement of the client, never "nothing sent". */
    noEvidence: boolean('no_evidence').notNull().default(false),
    noEvidenceAt: at('no_evidence_at'),
    noEvidenceBy: by('no_evidence_by'),
    status: varchar('status', { length: 10 })
      .notNull()
      .default('open')
      .$type<ItemStatus>(),
    returnReason: text('return_reason'),
    germanText: text('german_text'),
    version: integer('version').notNull().default(1),
  },
  (t) => ({
    ofIdx: index('clarification_intervals_of_idx').on(
      t.clarificationId,
      t.position
    ),
  })
);

/** Files for one interval; `selected` ones go to the pension office. */
export const clarificationEvidence = claims.table(
  'clarification_evidence',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    intervalId: uuid('interval_id')
      .notNull()
      .references(() => clarificationIntervals.id, { onDelete: 'cascade' }),
    /** Of the interval's activities; null: the whole interval. */
    activityId: uuid('activity_id'),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    selected: boolean('selected').notNull().default(false),
    byClient: boolean('by_client').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
    removedAt: at('removed_at'),
  },
  (t) => ({
    intervalIdx: index('clarification_evidence_interval_idx').on(t.intervalId),
    documentIdx: index('clarification_evidence_document_idx').on(t.documentId),
  })
);

export interface ResponseItem {
  kind: 'period' | 'interval';
  id: string;
  from: string;
  to: string;
  germanText: string;
  /** documents.id */
  evidence: string[];
  answer: Record<string, unknown>;
}

/** The German reply as staff approved it. Never changed; a later one is new. */
export const clarificationResponses = claims.table(
  'clarification_responses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clarificationId: uuid('clarification_id')
      .notNull()
      .references(() => clarifications.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    germanText: text('german_text').notNull(),
    items: jsonb('items').notNull().$type<ResponseItem[]>(),
    formId: uuid('form_id'),
    approvedBy: by('approved_by'),
    approvedAt: at('approved_at').notNull().defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('clarification_responses_version_uq').on(
      t.clarificationId,
      t.version
    ),
  })
);

/** Filled A0111 forms in versions; the client authorises each one. */
export const clarificationForms = claims.table(
  'clarification_forms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clarificationId: uuid('clarification_id')
      .notNull()
      .references(() => clarifications.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    edition: varchar('edition', { length: 100 }).notNull(),
    state: varchar('state', { length: 12 })
      .notNull()
      .default('waiting')
      .$type<'waiting' | 'authorised' | 'superseded'>(),
    values: jsonb('values').notNull().$type<A0111Values>(),
    contentKey: varchar('content_key', { length: 64 }).notNull(),
    shownDocumentId: uuid('shown_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    signedDocumentId: uuid('signed_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    confirmationText: text('confirmation_text'),
    signerId: by('signer_id'),
    authorisedAt: at('authorised_at'),
    supersededAt: at('superseded_at'),
    supersededReason: text('superseded_reason'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('clarification_forms_version_uq').on(
      t.clarificationId,
      t.version
    ),
  })
);

/** Append-only. */
export const clarificationEvents = claims.table(
  'clarification_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clarificationId: uuid('clarification_id')
      .notNull()
      .references(() => clarifications.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 30 }).notNull(),
    actorId: by('actor_id'),
    byClient: boolean('by_client').notNull().default(false),
    text: text('text'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    ofIdx: index('clarification_events_of_idx').on(
      t.clarificationId,
      t.createdAt
    ),
  })
);

export type ClarificationRow = typeof clarifications.$inferSelect;
export type PeriodRow = typeof clarificationPeriods.$inferSelect;
export type IntervalRow = typeof clarificationIntervals.$inferSelect;
export type EvidenceRow = typeof clarificationEvidence.$inferSelect;
export type ResponseRow = typeof clarificationResponses.$inferSelect;
export type FormRow = typeof clarificationForms.$inferSelect;
export type ClarificationEventRow = typeof clarificationEvents.$inferSelect;
