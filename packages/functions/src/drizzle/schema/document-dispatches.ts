import {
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
import { clientRequests } from './client-requests';
import {
  clientContactLog,
  clientUpdateTasks,
  type NextOfficeAction,
} from './client-updates';
import { lawFirmLetters } from './law-firm-letters';
import { documents, users } from './shared';
import type {
  DispatchChannel,
  FilePurpose,
  ItemSource,
} from '../../services/document-dispatches/rules';

/** What the record settled, as it was before (services/…/undo.ts). */
export interface DispatchUndo {
  officeAction: NextOfficeAction | null;
  /** client_task_documents that became "checked" with it. */
  files: string[];
  /** Request id → since when the client had asked for help with it. */
  help: Record<string, string>;
}

/**
 * Documents forwarded to the pension office, one row per dispatch (migration
 * 0117, handover v1.2 ch. 05). Written through services/document-dispatches
 * only. A row is what really went out, with its proof; nothing here is
 * planned or being sent.
 */
export const documentDispatches = claims.table(
  'document_dispatches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** Made by the form: the same one again is the same dispatch. */
    dispatchKey: uuid('dispatch_key').notNull(),
    /** The day it went out, not the day it was entered. */
    forwardedOn: date('forwarded_on').notNull(),
    channel: varchar('channel', { length: 20 })
      .notNull()
      .$type<DispatchChannel>(),
    pensionOffice: varchar('pension_office', { length: 255 }).notNull(),
    officeReference: varchar('office_reference', { length: 200 }),
    /** The letter of the office it answers. */
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    submittedBy: uuid('submitted_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    submittedByName: varchar('submitted_by_name', { length: 255 }).notNull(),
    notes: text('notes'),
    /** Its one `documents_forwarded` contact and its one E3 draft. */
    contactLogId: uuid('contact_log_id').references(() => clientContactLog.id, {
      onDelete: 'set null',
    }),
    draftTaskId: uuid('draft_task_id').references(() => clientUpdateTasks.id, {
      onDelete: 'set null',
    }),
    /**
     * Until when the office's portal access code works. For staff to read
     * only: it is not the reply deadline, and no task or e-mail uses it.
     */
    accessCodeExpiresOn: date('access_code_expires_on'),
    undo: jsonb('undo').$type<DispatchUndo>(),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Recorded in error. The row stays. */
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    voidReason: text('void_reason'),
  },
  (t) => ({
    keyUq: uniqueIndex('document_dispatches_key_uq').on(t.dispatchKey),
    claimIdx: index('document_dispatches_claim_idx').on(
      t.claimId,
      t.forwardedOn
    ),
    contactIdx: index('document_dispatches_contact_idx').on(t.contactLogId),
  })
);

/** Exactly what was sent. Names and answers are kept as they were. */
export const documentDispatchItems = claims.table(
  'document_dispatch_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    dispatchId: uuid('dispatch_id')
      .notNull()
      .references(() => documentDispatches.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    source: varchar('source', { length: 20 }).notNull().$type<ItemSource>(),
    /** Its id where it comes from (ItemSource). */
    sourceId: uuid('source_id').notNull(),
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    requestId: uuid('request_id').references(() => clientRequests.id, {
      onDelete: 'set null',
    }),
    /** In plain English, as the client reads it. */
    label: varchar('label', { length: 120 }).notNull(),
    fileName: varchar('file_name', { length: 255 }),
    answerText: text('answer_text'),
    /** Of a child-raising form or its answers (services/child-raising). */
    version: integer('version'),
  },
  (t) => ({
    dispatchIdx: index('document_dispatch_items_dispatch_idx').on(
      t.dispatchId,
      t.position
    ),
  })
);

/** Files staff add here: the proof, and what was sent from elsewhere. */
export const documentDispatchFiles = claims.table(
  'document_dispatch_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** Null until a record uses it. */
    dispatchId: uuid('dispatch_id').references(() => documentDispatches.id, {
      onDelete: 'cascade',
    }),
    purpose: varchar('purpose', { length: 10 }).notNull().$type<FilePurpose>(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    uploadedBy: uuid('uploaded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('document_dispatch_files_claim_idx').on(
      t.claimId,
      t.sha256
    ),
  })
);

export type DocumentDispatchRow = typeof documentDispatches.$inferSelect;
export type DocumentDispatchItemRow = typeof documentDispatchItems.$inferSelect;
