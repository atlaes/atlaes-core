import { sql } from 'drizzle-orm';
import {
  boolean,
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
import { lawFirmLetters } from './law-firm-letters';
import { documents, signatures, users } from './shared';
import type { AnswerChange } from '../../services/child-raising/changes';
import type { Answers } from '../../services/child-raising/engine';
import type { FormContent } from '../../services/child-raising/forms';
import type {
  EvidenceKind,
  FormKind,
} from '../../services/child-raising/questions';

const at = (name: string) => timestamp(name, { withTimezone: true });
const by = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/** What staff sent back: one question, or a whole section or certificate. */
export interface ReturnedItem {
  /** Section id, or 'evidence:<child>:<kind>'. */
  section: string;
  field: string | null;
  message: string;
}

/**
 * The V0800/V0805 questionnaire of a claim (migration 0141). One per claim;
 * where it stands is the state of its client request (accepts 'children').
 * Written through services/child-raising only.
 */
export const childRaisingQuestionnaires = claims.table(
  'child_raising_questionnaires',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id')
      .notNull()
      .references(() => clientRequests.id, { onDelete: 'cascade' }),
    /** The letter of the office that asked for it. */
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    answers: jsonb('answers').notNull().$type<Answers>(),
    /** Up by one with every change; an older page cannot overwrite. */
    revision: integer('revision').notNull().default(1),
    /** German of staff for the client's own words, by form and entry. */
    wording: jsonb('wording')
      .notNull()
      .default({})
      .$type<Record<string, string>>(),
    returned: jsonb('returned').notNull().default([]).$type<ReturnedItem[]>(),
    createdBy: by('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    claimUq: uniqueIndex('child_raising_questionnaires_claim_uq').on(t.claimId),
    requestUq: uniqueIndex('child_raising_questionnaires_request_uq').on(
      t.requestId
    ),
  })
);

export type { AnswerChange };
export type ChangeChannel = 'account' | 'phone' | 'email' | 'review';

/**
 * Append-only: all answers as they were after the client confirmed them, or
 * after a correction by staff.
 */
export const childRaisingVersions = claims.table(
  'child_raising_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionnaireId: uuid('questionnaire_id')
      .notNull()
      .references(() => childRaisingQuestionnaires.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    answers: jsonb('answers').notNull().$type<Answers>(),
    byClient: boolean('by_client').notNull(),
    actorId: by('actor_id'),
    channel: varchar('channel', { length: 10 })
      .notNull()
      .$type<ChangeChannel>(),
    note: text('note'),
    /** Of a correction by staff: what was there before, and what is now. */
    changes: jsonb('changes').notNull().default([]).$type<AnswerChange[]>(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('child_raising_versions_uq').on(
      t.questionnaireId,
      t.version
    ),
  })
);

/** The certificates of each child. */
export const childRaisingEvidence = claims.table(
  'child_raising_evidence',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionnaireId: uuid('questionnaire_id')
      .notNull()
      .references(() => childRaisingQuestionnaires.id, { onDelete: 'cascade' }),
    childKey: varchar('child_key', { length: 20 }).notNull(),
    kind: varchar('kind', { length: 30 }).notNull().$type<EvidenceKind>(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** False: staff linked a file that was here already. */
    byClient: boolean('by_client').notNull(),
    addedBy: by('added_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    removedAt: at('removed_at'),
    removedReason: text('removed_reason'),
  },
  (t) => ({
    questionnaireIdx: index('child_raising_evidence_idx').on(t.questionnaireId),
  })
);

export type ChildFormState = 'waiting' | 'authorised' | 'superseded';

/**
 * Each version of a V0800 or V0805: what it says, and when the client
 * authorised it. No row is changed after that but to supersede it. At most
 * one version of a form waits or is current.
 */
export const childRaisingForms = claims.table(
  'child_raising_forms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionnaireId: uuid('questionnaire_id')
      .notNull()
      .references(() => childRaisingQuestionnaires.id, { onDelete: 'cascade' }),
    /** 'v0800' or 'v0805:<child key>' */
    formKey: varchar('form_key', { length: 30 }).notNull(),
    kind: varchar('kind', { length: 10 }).notNull().$type<FormKind>(),
    version: integer('version').notNull(),
    /** Of the official form; null: made without its PDF. */
    edition: varchar('edition', { length: 20 }),
    state: varchar('state', { length: 12 }).notNull().$type<ChildFormState>(),
    content: jsonb('content').notNull().$type<FormContent>(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    /** Entries the PDF has no place for. */
    notPlaced: jsonb('not_placed').notNull().default([]).$type<string[]>(),
    /** The preview the client read. */
    shownS3Key: varchar('shown_s3_key', { length: 500 }),
    /** The signed PDF. */
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    confirmationText: text('confirmation_text'),
    signatureId: uuid('signature_id').references(() => signatures.id, {
      onDelete: 'set null',
    }),
    signerId: by('signer_id'),
    authorisedAt: at('authorised_at'),
    /** The task for the signature of the other parent. */
    parentRequestId: uuid('parent_request_id').references(
      () => clientRequests.id,
      { onDelete: 'set null' }
    ),
    createdAt: at('created_at').notNull().defaultNow(),
    supersededAt: at('superseded_at'),
    supersededReason: text('superseded_reason'),
  },
  (t) => ({
    versionUq: uniqueIndex('child_raising_forms_version_uq').on(
      t.questionnaireId,
      t.formKey,
      t.version
    ),
    currentUq: uniqueIndex('child_raising_forms_current_uq')
      .on(t.questionnaireId, t.formKey)
      .where(sql`${t.state} <> 'superseded'`),
  })
);

export type ChildRaisingRow = typeof childRaisingQuestionnaires.$inferSelect;
export type ChildRaisingVersionRow = typeof childRaisingVersions.$inferSelect;
export type ChildRaisingEvidenceRow = typeof childRaisingEvidence.$inferSelect;
export type ChildRaisingFormRow = typeof childRaisingForms.$inferSelect;
