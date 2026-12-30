import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import {
  payoutReleases,
  type PayoutAccount,
  type PayoutRouteChoiceLog,
} from './payout';
import { documents, users } from './shared';

/**
 * Holds on one release (migration 0086). The claim's payout hold stops the
 * whole case, the client's signature included; this one stops the transfers
 * of one release only. Written by services/payout-flow/bank-change.ts,
 * read through `payout_releases.held_at`.
 */
export const PAYOUT_HOLD_KINDS = ['bank_change'] as const;
export type PayoutHoldKind = (typeof PAYOUT_HOLD_KINDS)[number];

/**
 * What staff know about the transfer when they place the hold. 'uncertain':
 * it may be under way without a record, so it is checked first.
 */
export type PayoutHoldExecution = 'not_started' | 'uncertain';

/** An open transfer line taken out of the queue with its instruction. */
export interface RemovedPayoutLine {
  id: string;
  part: number;
  parts: number;
  amount: string;
  plannedOn: string | null;
  /** Went out after all, to the replaced account (bank-change.ts). */
  sentOn?: string | null;
}

export const payoutReleaseHolds = claims.table(
  'payout_release_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 20 }).$type<PayoutHoldKind>().notNull(),
    /** Internal; the law firm sees `firmReason` only. */
    reason: text('reason').notNull(),
    firmReason: varchar('firm_reason', { length: 200 }),
    execution: varchar('execution', { length: 20 })
      .$type<PayoutHoldExecution>()
      .notNull()
      .default('not_started'),
    placedBy: uuid('placed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    placedAt: timestamp('placed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Manager: what was really sent is recorded, the rest is not under way.
    reconciledBy: uuid('reconciled_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    reconcileNote: text('reconcile_note'),
    // The client was let back in to enter an account and sign again.
    reopenedBy: uuid('reopened_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenNote: text('reopen_note'),
    removedLines: jsonb('removed_lines').$type<RemovedPayoutLine[]>(),
    liftedBy: uuid('lifted_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftNote: text('lift_note'),
  },
  (t) => ({
    openUq: uniqueIndex('payout_release_holds_open_uq')
      .on(t.releaseId, t.kind)
      .where(sql`${t.liftedAt} is null`),
    claimIdx: index('payout_release_holds_claim_idx').on(t.claimId),
  })
);
export type PayoutReleaseHold = typeof payoutReleaseHolds.$inferSelect;

/**
 * Signed payment instructions that were replaced (migration 0086). Never
 * changed and never used for a transfer; the current one is on the release.
 */
export const payoutInstructions = claims.table(
  'payout_instructions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    holdId: uuid('hold_id').references(() => payoutReleaseHolds.id, {
      onDelete: 'set null',
    }),
    zeDocumentNumber: varchar('ze_document_number', { length: 40 }),
    zeDocumentId: uuid('ze_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    zeS3Key: varchar('ze_s3_key', { length: 500 }),
    zeSha256: varchar('ze_sha256', { length: 64 }),
    route: varchar('route', { length: 1 }),
    account: jsonb('account').$type<PayoutAccount>(),
    routeChoice: jsonb('route_choice').$type<PayoutRouteChoiceLog>(),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signerIp: varchar('signer_ip', { length: 64 }),
    auditRecord: jsonb('audit_record'),
    providerListedAt: timestamp('provider_listed_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededBy: uuid('superseded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => ({
    versionUq: uniqueIndex('payout_instructions_version_uq').on(
      t.releaseId,
      t.version
    ),
    claimIdx: index('payout_instructions_claim_idx').on(t.claimId),
  })
);

/**
 * The law firm marked a transfer as paid that was stopped or replaced
 * (migration 0086). Written by services/payout-flow/transfer-reports.ts;
 * while one is open, nothing of the release can be let through again.
 */
export const payoutTransferReports = claims.table(
  'payout_transfer_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    /** No reference: a replaced transfer is no longer a line. */
    lineId: uuid('line_id').notNull(),
    replaced: boolean('replaced').notNull().default(false),
    kind: varchar('kind', { length: 10 })
      .$type<'client' | 'atlaes'>()
      .notNull(),
    part: integer('part').notNull(),
    parts: integer('parts').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    /** The day the firm entered. */
    paidOn: date('paid_on').notNull(),
    reportedBy: uuid('reported_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reportedAt: timestamp('reported_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    outcome: varchar('outcome', { length: 10 }).$type<'sent' | 'not_sent'>(),
    note: text('note'),
    resolvedBy: uuid('resolved_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => ({
    openUq: uniqueIndex('payout_transfer_reports_open_uq')
      .on(t.lineId)
      .where(sql`${t.resolvedAt} is null`),
    releaseIdx: index('payout_transfer_reports_release_idx').on(t.releaseId),
  })
);
export type PayoutTransferReport = typeof payoutTransferReports.$inferSelect;
