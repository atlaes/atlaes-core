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
export const PAYOUT_HOLD_KINDS = ['bank_change', 'returned_payment'] as const;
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

/** A client transfer as it was recorded before it came back. */
export interface ReturnedTransfer {
  lineId: string;
  part: number;
  parts: number;
  amount: string;
  paidOn: string;
  paidBy: string | null;
  paidAt: string | null;
}

/** Where the money is: with the law firm, with SummitFX, or on its way. */
export const RETURN_LOCATIONS = ['law_firm', 'summitfx', 'unknown'] as const;
export type ReturnLocation = (typeof RETURN_LOCATIONS)[number];

export const RETURN_OUTCOMES = [
  /** A manager authorised a new transfer. */
  'retry',
  /** It never left; the transfer is open again as before. */
  'not_sent',
  /** It had not come back; the first record is restored. */
  'mistake',
  /** The law firm had already sent it again. */
  'sent_again',
  /** All of it came back, and the payout was taken off this case. */
  'cancelled',
  /** The sender had paid twice and has the money back. */
  'to_sender',
] as const;
export type ReturnOutcome = (typeof RETURN_OUTCOMES)[number];

export interface ReturnFollowUp {
  step: 'recorded' | 'checked' | 'ended';
  /** Entry for the log of the investigation. */
  text: string;
  actorId: string;
  at: string;
}

/**
 * A payment to the client that came back (migration 0111), with the first
 * transfer as it was. Written by services/payout-flow/returned-payments.ts;
 * one open record per release.
 */
export const payoutReturns = claims.table(
  'payout_returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    holdId: uuid('hold_id').references(() => payoutReleaseHolds.id, {
      onDelete: 'set null',
    }),
    /** 'line': the law firm's transfer; 'onward': SummitFX's payment. */
    leg: varchar('leg', { length: 10 }).$type<'line' | 'onward'>().notNull(),
    instructionVersion: integer('instruction_version').notNull(),
    transfers: jsonb('transfers')
      .$type<ReturnedTransfer[]>()
      .notNull()
      .default([]),
    sentEur: numeric('sent_eur', { precision: 12, scale: 2 }).notNull(),
    onward: jsonb('onward').$type<{
      amount: string | null;
      currency: string | null;
      date: string;
    }>(),
    /** What the record changed, to restore it after a mistake. */
    prior: jsonb('prior').$type<{
      receiptStatus: string | null;
      receiptStatusAt: string | null;
      expectedArrival: string | null;
      paidOutAt: string | null;
    }>(),
    source: varchar('source', { length: 10 })
      .$type<'staff' | 'firm'>()
      .notNull(),
    reason: text('reason').notNull(),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // The check: where it is, how much is back, on what evidence.
    location: varchar('location', { length: 10 }).$type<ReturnLocation>(),
    returnedAmount: numeric('returned_amount', { precision: 14, scale: 2 }),
    returnedCurrency: varchar('returned_currency', { length: 3 }),
    returnedOn: date('returned_on'),
    evidence: text('evidence'),
    /** ATLAES caused the return and covers the difference. */
    atlaesError: boolean('atlaes_error').notNull().default(false),
    checkedBy: uuid('checked_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    // The end of the case, by a manager.
    /** Day ATLAES's money for the difference reached the law firm. */
    coverOn: date('cover_on'),
    retryEur: numeric('retry_eur', { precision: 12, scale: 2 }),
    outcome: varchar('outcome', { length: 12 }).$type<ReturnOutcome>(),
    note: text('note'),
    closedBy: uuid('closed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /**
     * Follow-up steps that still have to run (tasks, documents, log entry).
     * Written with the action itself, emptied when they are done; the daily
     * check runs what a crash left here.
     */
    followUp: jsonb('follow_up')
      .$type<ReturnFollowUp[]>()
      .notNull()
      .default([]),
  },
  (t) => ({
    openUq: uniqueIndex('payout_returns_open_uq')
      .on(t.releaseId)
      .where(sql`${t.closedAt} is null`),
    claimIdx: index('payout_returns_claim_idx').on(t.claimId),
  })
);
export type PayoutReturn = typeof payoutReturns.$inferSelect;
