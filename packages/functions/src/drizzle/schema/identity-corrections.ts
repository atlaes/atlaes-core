import {
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { documents, users } from './shared';
import { claims, claimsTable } from './claims';
import { correctionHolds } from './correction-holds';

/** The client who applies, or the late spouse who was insured. */
export type IdentityPerson = 'applicant' | 'deceased';
export type CorrectionStage =
  | 'before_release'
  /** With the law firm, not posted as far as ATLAES knows. */
  | 'with_firm'
  | 'posted'
  | 'closed';

export interface IdentityChange {
  field: string;
  before: string | null;
  after: string | null;
}

/** A paper the client signed with the old value. */
export interface SignedDocument {
  key: 'a1310' | 'poa' | 'reply' | 'a1002' | 'direct_forms';
  /** The new paper is on file; null while it is missing. */
  settledAt: string | null;
  settledBy: string | null;
  evidenceDocumentId: string | null;
  note: string | null;
}

/**
 * Corrections of identity data by staff (migration 0102, launch handover
 * ch. 03). Written through services/identity-corrections.ts only. The
 * values are nowhere else: timeline and audit log name the fields.
 */
export const identityCorrections = claims.table(
  'identity_corrections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    person: varchar('person', { length: 20 }).notNull().$type<IdentityPerson>(),
    changes: jsonb('changes').notNull().$type<IdentityChange[]>(),
    reason: text('reason').notNull(),
    evidenceDocumentId: uuid('evidence_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    stage: varchar('stage', { length: 20 }).notNull().$type<CorrectionStage>(),
    affectedDocuments: jsonb('affected_documents').notNull().$type<string[]>(),
    signedDocuments: jsonb('signed_documents')
      .notNull()
      .$type<SignedDocument[]>(),
    holdId: uuid('hold_id').references(() => correctionHolds.id, {
      onDelete: 'set null',
    }),
    // The pack version the firm has with the old values.
    supersededVersion: integer('superseded_version'),
    correctedBy: uuid('corrected_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('identity_corrections_claim_idx').on(
      t.claimId,
      t.createdAt
    ),
  })
);

export type IdentityCorrectionRow = typeof identityCorrections.$inferSelect;
