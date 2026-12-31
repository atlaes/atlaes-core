import { sql } from 'drizzle-orm';
import {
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
import { documents, signatures, users } from './shared';
import type {
  PaperDetails,
  SignablePaper,
} from '../../services/document-signing/rules';

export type AuthorisationState = 'waiting' | 'authorised' | 'superseded';
export type AuthorisationSource =
  /** With the order. */
  | 'order'
  /** Signed before this table existed (migration 0124). */
  | 'existing'
  /** Confirmed in the account: "Sign and send to our team". */
  | 'online'
  /** A signed paper that staff confirmed. */
  | 'paper';

/**
 * Per document of a GPR claim each version the client authorised or is
 * asked to (migration 0124). At most one version per document is current
 * and one waits. Written through services/document-signing only.
 */
export const documentAuthorisations = claims.table(
  'document_authorisations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    paper: varchar('paper', { length: 20 }).notNull().$type<SignablePaper>(),
    version: integer('version').notNull(),
    state: varchar('state', { length: 12 })
      .notNull()
      .$type<AuthorisationState>(),
    source: varchar('source', { length: 12 })
      .notNull()
      .$type<AuthorisationSource>(),
    /** The claim's details this version was made from. */
    details: jsonb('details').notNull().$type<PaperDetails>(),
    signatureId: uuid('signature_id').references(() => signatures.id, {
      onDelete: 'set null',
    }),
    signerId: uuid('signer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    authorisedAt: timestamp('authorised_at', { withTimezone: true }),
    /** The sentence the client confirmed. */
    confirmationText: text('confirmation_text'),
    /** The unsigned PDF the client reads, and the signed one. */
    shownS3Key: varchar('shown_s3_key', { length: 500 }),
    signedS3Key: varchar('signed_s3_key', { length: 500 }),
    /** Direct route: everything the shown forms were made from. */
    shownHash: varchar('shown_hash', { length: 64 }),
    /** Source 'paper': the scan. */
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    requestId: uuid('request_id').references(() => clientRequests.id, {
      onDelete: 'set null',
    }),
    requestedBy: uuid('requested_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    supersededReason: text('superseded_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('document_authorisations_version_uq').on(
      t.claimId,
      t.paper,
      t.version
    ),
    currentUq: uniqueIndex('document_authorisations_current_uq')
      .on(t.claimId, t.paper)
      .where(sql`${t.state} = 'authorised'`),
    waitingUq: uniqueIndex('document_authorisations_waiting_uq')
      .on(t.claimId, t.paper)
      .where(sql`${t.state} = 'waiting'`),
    requestIdx: index('document_authorisations_request_idx').on(t.requestId),
  })
);

export type DocumentAuthorisationRow =
  typeof documentAuthorisations.$inferSelect;
