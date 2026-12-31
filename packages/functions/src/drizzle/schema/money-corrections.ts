import { sql } from 'drizzle-orm';
import {
  bigserial,
  date,
  decimal,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { payoutReleases } from './payout';
import { statementLines } from './payout-queue';
import { users } from './shared';

/** An assignment as it was when it was taken back. */
export interface AssignmentSnapshot {
  amountEur: string;
  valueDate: string;
  /** How the credit came to the case: the rule or the person. */
  assignment: {
    how: 'rule' | 'person' | 'by_hand';
    by: string | null;
    at: string | null;
    matchReason: string | null;
    evidence: unknown;
    note: string | null;
  };
  release: {
    status: string;
    matchedAt: string | null;
    invitedAt: string | null;
    signedAt: string | null;
    zeDocumentNumber: string | null;
    instructionVersion: number;
  };
  invoices: { id: string; number: string | null; status: string }[];
  emails: { template: string; at: string | null }[];
  /** What is logged about the release, the client's steps included. */
  history: { action: string; at: string | null; by: string | null }[];
  removedLines: {
    id: string;
    kind: string;
    amount: string;
    /** Set when the transfer had been made. */
    paidOn?: string | null;
  }[];
  clientTold: boolean;
}

/** Assignments that were taken back (migration 0109); never changed. */
export const assignmentCorrections = claims.table(
  'assignment_corrections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id,
      { onDelete: 'set null' }
    ),
    reason: text('reason').notNull(),
    evidence: text('evidence'),
    snapshot: jsonb('snapshot').$type<AssignmentSnapshot>().notNull(),
    correctedBy: uuid('corrected_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    correctedAt: timestamp('corrected_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    releaseUq: uniqueIndex('assignment_corrections_release_uq').on(t.releaseId),
    claimIdx: index('assignment_corrections_claim_idx').on(t.claimId),
  })
);

/**
 * `same`: the refund of the platform is the money already paid; it is not
 * paid again. `separate`: another payment; the platform goes on. `twice`:
 * the sender paid the same refund again; the second credit goes back.
 */
export type OldProcessDecision = 'same' | 'separate' | 'twice';

/** Refunds handled by the process before the platform (migration 0110). */
export const oldProcessPayments = claims.table(
  'old_process_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    firstName: varchar('first_name', { length: 255 }).notNull(),
    lastName: varchar('last_name', { length: 255 }).notNull(),
    vsnr: varchar('vsnr', { length: 20 }),
    lawFirmRef: varchar('law_firm_ref', { length: 100 }),
    amount: decimal('amount', { precision: 12, scale: 2 }),
    receivedOn: date('received_on'),
    /** Its reference in the old records. */
    reference: text('reference'),
    note: text('note'),
    dedupeHash: varchar('dedupe_hash', { length: 64 }).notNull(),
    source: varchar('source', { length: 10 })
      .$type<'manual' | 'import'>()
      .notNull()
      .default('manual'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    removedReason: text('removed_reason'),
  },
  (t) => ({
    dedupeUq: uniqueIndex('old_process_payments_dedupe_uq')
      .on(t.dedupeHash)
      .where(sql`${t.removedAt} is null`),
  })
);
export type OldProcessPayment = typeof oldProcessPayments.$inferSelect;

/** What managers decided, per entry and case. The last row counts. */
export const oldProcessDecisions = claims.table(
  'old_process_decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => oldProcessPayments.id, { onDelete: 'cascade' }),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    decision: varchar('decision', { length: 10 })
      .$type<OldProcessDecision>()
      .notNull(),
    /**
     * `same`: the payout that was taken back. Null: no credit came yet.
     * `twice`: the payout of the second credit, taken back unless sent.
     */
    releaseId: uuid('release_id').references(() => payoutReleases.id, {
      onDelete: 'set null',
    }),
    /** `twice`: the second credit on the bank statement, if it has a line. */
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id,
      { onDelete: 'set null' }
    ),
    reason: text('reason').notNull(),
    decidedBy: uuid('decided_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    entryIdx: index('old_process_decisions_entry_idx').on(t.entryId, t.claimId),
  })
);
export type OldProcessDecisionRow = typeof oldProcessDecisions.$inferSelect;
