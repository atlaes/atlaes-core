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
import { claims, claimsTable } from './claims';
import { clientContactLog } from './client-updates';
import { lawFirmLetters } from './law-firm-letters';
import { documents, users } from './shared';
import type {
  RequestAccepts,
  RequestAction,
  RequestKind,
  RequestState,
} from '../../services/client-requests/rules';

/**
 * What the client is asked for, per claim (migration 0075, handover v1.2
 * ch. 05/06). Written through services/client-requests only.
 */
export const clientRequests = claims.table(
  'client_requests',
  {
    // Also `client_task_documents.customer_task_id` and the id in the link
    // /account/tasks/:id.
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 30 }).notNull().$type<RequestKind>(),
    title: varchar('title', { length: 200 }),
    /** What the client reads. */
    text: text('text').notNull(),
    accepts: varchar('accepts', { length: 10 })
      .notNull()
      .default('files')
      .$type<RequestAccepts>(),
    button: varchar('button', { length: 60 }).notNull(),
    /** The claim document it is about; an upload replaces it … */
    documentRole: varchar('document_role', { length: 50 }),
    /** … unless only this page or field was asked for. */
    part: varchar('part', { length: 200 }),
    /** The client's date. */
    dueDate: date('due_date'),
    /** The real one; staff only. */
    officeDeadline: date('office_deadline'),
    state: varchar('state', { length: 10 })
      .notNull()
      .default('open')
      .$type<RequestState>(),
    /** Up by one each time it is opened again. */
    round: integer('round').notNull().default(1),
    reopenReason: text('reopen_reason'),
    contactLogId: uuid('contact_log_id').references(() => clientContactLog.id, {
      onDelete: 'set null',
    }),
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    /** A form the client can download with it. */
    formDocumentId: uuid('form_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** One request per cause, for whatever opens requests by itself. */
    sourceKey: varchar('source_key', { length: 150 }),
    /** "I need help", until staff settled it. */
    helpAskedAt: timestamp('help_asked_at', { withTimezone: true }),
    /** "I need more time": reminders for this request pause until then. */
    expectedDate: date('expected_date'),
    /** Staff only: what of the old task could not be read (0075). */
    importNote: text('import_note'),
    /** The last round the client was e-mailed about: one e-mail per round. */
    emailedRound: integer('emailed_round').notNull().default(0),
    requestedBy: uuid('requested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    closeReason: text('close_reason'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    sourceKeyUq: uniqueIndex('client_requests_source_key_uq').on(t.sourceKey),
    claimIdx: index('client_requests_claim_idx').on(t.claimId, t.createdAt),
    stateIdx: index('client_requests_state_idx').on(t.state),
  })
);

/** Append-only history, with the client's written answers. */
export const clientRequestEvents = claims.table(
  'client_request_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => clientRequests.id, { onDelete: 'cascade' }),
    round: integer('round').notNull(),
    action: varchar('action', { length: 20 }).notNull().$type<RequestAction>(),
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    byClient: boolean('by_client').notNull().default(false),
    text: text('text'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    requestIdx: index('client_request_events_request_idx').on(
      t.requestId,
      t.createdAt
    ),
  })
);

/**
 * What a newer file replaced (migration 0076). `claim_documents` holds only
 * the current files. Written through services/claim-document-versions.ts.
 */
export const claimDocumentVersions = claims.table(
  'claim_document_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    documentRole: varchar('document_role', { length: 50 }).notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededBy: uuid('superseded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    replacedByDocumentId: uuid('replaced_by_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    requestId: uuid('request_id').references(() => clientRequests.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
  },
  (t) => ({
    claimIdx: index('claim_document_versions_claim_idx').on(
      t.claimId,
      t.supersededAt
    ),
    documentIdx: index('claim_document_versions_document_idx').on(t.documentId),
  })
);

export type ClientRequestRow = typeof clientRequests.$inferSelect;
export type ClientRequestEventRow = typeof clientRequestEvents.$inferSelect;
export type ClaimDocumentVersionRow = typeof claimDocumentVersions.$inferSelect;
