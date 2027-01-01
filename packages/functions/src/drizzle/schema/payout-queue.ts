/**
 * Incoming funds, invoices and the law-firm payout queue (platform brief
 * 16 Sep 2026, Part 2: E1 "funds received", §1 fee and invoice, §5 payout
 * queue, §6 invoicing). Migration 0021.
 *
 *  - statement_imports / statement_lines: the firm's account-statement
 *    uploads, one row per statement line; unmatched credits form the
 *    ATLAES reconciliation queue.
 *  - funds_receipts: one row per E1 (amount and value date from the
 *    statement are authoritative) with the frozen fee split. A later
 *    additional payment on the same case is a new receipt.
 *  - invoices: the ATLAES fee invoice per receipt (Lexoffice); corrections
 *    only by a cancellation row + a new invoice, never by editing.
 *  - payout_lines: the transfer lines the firm executes (ATLAES share,
 *    client remainder); replaces the gsheet "Übersicht Überweisungen".
 *
 * Claim-level columns added by 0021 (invoice_number, paid_out_at) are read
 * through `services/payout-queue/claim-columns.ts` because claims.ts is
 * owned by another stream. The client release (route, account, signed ZE)
 * lives in `payout.ts` (payout_releases, migration 0020); each receipt
 * links to its release row.
 */

import type { MatchEvidence } from '../../services/statement-import/gpr-match';
import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  decimal,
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
import { lawFirms, users } from './shared';
import { payoutReleases } from './payout';

export const STATEMENT_LINE_STATUSES = [
  'matched', // credit matched to a case, funds booked (E1)
  // In the reconciliation queue. With a claimId: matched to that case, but
  // the funds are not booked (yet); a repeated upload finishes it.
  'unmatched',
  'assigned', // unmatched credit later assigned by ATLAES, funds booked
  'dismissed', // ATLAES decided it is not a refund receipt
  // Belongs to a case outside the platform (claims.outside_handoffs):
  // never matched or booked, but still known when it is uploaded again.
  'outside',
  'debit', // outgoing / zero line, ignored
  'duplicate', // already imported from an earlier statement
  'invalid', // no parsable amount or date
] as const;
export type StatementLineStatus = (typeof STATEMENT_LINE_STATUSES)[number];

/** What became of an uploaded file (migration 0084). */
export const STATEMENT_IMPORT_STATES = [
  'not_stored', // storing it failed; the uploader was asked to try again
  'received', // stored, not processed yet (or the processing was cut off)
  'needs_columns', // staff have to choose its columns or confirm it
  'failed', // could not be read or booked, see `error`
  'done', // every row is a statement line
] as const;
export type StatementImportState = (typeof STATEMENT_IMPORT_STATES)[number];

/**
 * What staff confirmed about the columns of a file, per firm and heading row
 * (migration 0095). At most one per layout is not withdrawn (unique index in
 * the migration).
 */
export const statementLayouts = claims.table('statement_layouts', {
  id: uuid('id').defaultRandom().primaryKey(),
  lawFirmId: uuid('law_firm_id')
    .notNull()
    .references(() => lawFirms.id),
  /** The headings as JSON; `layoutHash` is the md5 of it. */
  layout: text('layout').notNull(),
  layoutHash: varchar('layout_hash', { length: 32 }).notNull(),
  columnMap: jsonb('column_map').notNull(),
  confirmedBy: uuid('confirmed_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  withdrawnBy: uuid('withdrawn_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  withdrawReason: text('withdraw_reason'),
  /** The right answer by the manager who withdrew it; only a suggestion. */
  correction: jsonb('correction'),
  /** Facts about the files it was confirmed on (statement-import/gate.ts). */
  profile: jsonb('profile').$type<string[]>(),
  /** A manager vouched for the answer and for everything in `profile`. */
  managerConfirmed: boolean('manager_confirmed').notNull().default(false),
});

export const statementImports = claims.table(
  'statement_imports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lawFirmId: uuid('law_firm_id')
      .notNull()
      .references(() => lawFirms.id),
    uploadedBy: uuid('uploaded_by').references(() => users.id),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    fileKind: varchar('file_kind', { length: 10 }).notNull(), // 'xlsx' | 'csv'
    // The original file; null when storing it failed (or before Dec 2026).
    s3Key: varchar('s3_key', { length: 500 }),
    columnMap: jsonb('column_map').notNull(),
    // The saved answer it was read with (migration 0095).
    layoutId: uuid('layout_id').references(() => statementLayouts.id, {
      onDelete: 'set null',
    }),
    lineCount: integer('line_count').notNull().default(0),
    matchedCount: integer('matched_count').notNull().default(0),
    unmatchedCount: integer('unmatched_count').notNull().default(0),
    matchedTotal: decimal('matched_total', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    // Migration 0084. sha256 of the file: the same file is one import.
    fileHash: varchar('file_hash', { length: 64 }),
    state: varchar('state', { length: 20 })
      .$type<StatementImportState>()
      .notNull()
      .default('done'),
    /** Why it was not processed; for staff. */
    error: text('error'),
    uploadedVia: varchar('uploaded_via', { length: 10 })
      .$type<'firm' | 'staff'>()
      .notNull()
      .default('firm'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    // Counted in the file itself; null for imports from before 0084.
    fileRows: integer('file_rows'),
    fileTotal: decimal('file_total', { precision: 14, scale: 2 }),
    // The period covered: from the rows, the head of the file, or staff.
    periodFrom: date('period_from'),
    periodTo: date('period_to'),
    periodSource: varchar('period_source', { length: 10 }).$type<
      'rows' | 'file' | 'staff'
    >(),
    periodNote: text('period_note'),
    // Migration 0096: a manager had the file booked although it was refused.
    overrideReason: text('override_reason'),
    overrideBy: uuid('override_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    overrideAt: timestamp('override_at', { withTimezone: true }),
    /** The refusals and the figures the manager confirmed. */
    overrideDetails: jsonb('override_details'),
    // Who confirmed the summary it was booked with.
    confirmedBy: uuid('confirmed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    firmIdx: index('statement_imports_firm_idx').on(t.lawFirmId, t.createdAt),
    fileIdx: uniqueIndex('statement_imports_firm_file_uq')
      .on(t.lawFirmId, t.fileHash)
      .where(sql`${t.fileHash} is not null`),
  })
);

export const statementLines = claims.table(
  'statement_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    importId: uuid('import_id')
      .notNull()
      .references(() => statementImports.id, { onDelete: 'cascade' }),
    lawFirmId: uuid('law_firm_id')
      .notNull()
      .references(() => lawFirms.id),
    lineNo: integer('line_no').notNull(),
    valueDate: date('value_date'),
    amount: decimal('amount', { precision: 12, scale: 2 }),
    reference: text('reference'),
    payer: varchar('payer', { length: 255 }),
    raw: jsonb('raw'),
    status: varchar('status', { length: 20 }).notNull(),
    matchReason: varchar('match_reason', { length: 20 }),
    // GPR: what the rule compared (statement-import/gpr-match.ts, 0109).
    matchEvidence: jsonb('match_evidence').$type<MatchEvidence>(),
    claimId: uuid('claim_id').references(() => claimsTable.id),
    suggestedClaimIds: jsonb('suggested_claim_ids').$type<string[]>(),
    // Free-text hint from the firm ("Suggest a case"); ATLAES decides.
    firmSuggestion: text('firm_suggestion'),
    firmSuggestedAt: timestamp('firm_suggested_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    // The automatic booking on `claimId` was started and has not finished:
    // only such a line may be booked by a repeated upload (0063).
    bookingStartedAt: timestamp('booking_started_at', { withTimezone: true }),
    // A possible duplicate passed on to a manager (0167): from then on only a
    // manager assigns or dismisses it. Stays when it is decided.
    duplicateDisputedAt: timestamp('duplicate_disputed_at', {
      withTimezone: true,
    }),
    duplicateDisputedBy: uuid('duplicate_disputed_by').references(
      () => users.id,
      { onDelete: 'set null' }
    ),
    duplicateDisputeReason: text('duplicate_dispute_reason'),
    // sha256(firm|value date|amount|reference|payer). The same booking in
    // two overlapping statements is imported once; identical lines within
    // one statement are separate payments (counted, not dropped).
    dedupeHash: varchar('dedupe_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    importIdx: index('statement_lines_import_idx').on(t.importId),
    statusIdx: index('statement_lines_status_idx').on(t.status),
    dedupeIdx: index('statement_lines_dedupe_idx').on(
      t.lawFirmId,
      t.dedupeHash
    ),
  })
);

export const fundsReceipts = claims.table(
  'funds_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id),
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id
    ),
    amountReceived: decimal('amount_received', {
      precision: 12,
      scale: 2,
    }).notNull(),
    valueDate: date('value_date').notNull(),
    fee: decimal('fee', { precision: 12, scale: 2 }).notNull(),
    feeCapped: boolean('fee_capped').notNull().default(false),
    smallRefund: boolean('small_refund').notNull().default(false),
    lawFirmFee: decimal('law_firm_fee', { precision: 12, scale: 2 }).notNull(),
    atlaesShare: decimal('atlaes_share', { precision: 12, scale: 2 }).notNull(),
    clientAmount: decimal('client_amount', {
      precision: 12,
      scale: 2,
    }).notNull(),
    // Deregistration surcharge included in fee/atlaesShare (migration 0028).
    deregistrationSurcharge: decimal('deregistration_surcharge', {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default('0'),
    feeConfig: jsonb('fee_config').notNull(),
    // Decision (Bescheid) amount at the time of the check; OCR, informational.
    decisionAmount: decimal('decision_amount', { precision: 12, scale: 2 }),
    amountMismatch: boolean('amount_mismatch').notNull().default(false),
    notificationKind: varchar('notification_kind', { length: 4 }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // The client's release row for this E1 (payout.ts, payout_releases).
    payoutReleaseId: uuid('payout_release_id'),
    // Set when the client's release (signed ZE) covers this receipt and
    // its payout lines were created.
    releasedAt: timestamp('released_at', { withTimezone: true }),
    recordedBy: uuid('recorded_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    claimIdx: index('funds_receipts_claim_idx').on(t.claimId),
    lineIdx: uniqueIndex('funds_receipts_statement_line_uq').on(
      t.statementLineId
    ),
  })
);

export const INVOICE_STATUSES = [
  'pending', // no invoice provider configured / provider call failed
  'issued',
  'paid',
  'cancelled',
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const invoices = claims.table(
  'invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id),
    fundsReceiptId: uuid('funds_receipt_id').references(() => fundsReceipts.id),
    kind: varchar('kind', { length: 20 }).notNull().default('invoice'), // 'invoice' | 'cancellation'
    cancelsInvoiceId: uuid('cancels_invoice_id'),
    provider: varchar('provider', { length: 20 }).notNull(), // 'lexoffice' | 'none'
    providerId: varchar('provider_id', { length: 100 }),
    invoiceNumber: varchar('invoice_number', { length: 50 }),
    status: varchar('status', { length: 20 }).notNull(),
    grossAmount: decimal('gross_amount', { precision: 12, scale: 2 }).notNull(),
    taxRatePercent: decimal('tax_rate_percent', {
      precision: 5,
      scale: 2,
    }).notNull(),
    voucherDate: date('voucher_date').notNull(),
    pdfS3Key: varchar('pdf_s3_key', { length: 500 }),
    lastError: text('last_error'),
    // Migration 0063. While no providerId is on record: 'not_created' = the
    // last attempt is known not to have made a voucher; 'unknown' (also
    // null) = it may have, so a retry looks for it in the provider first.
    createOutcome: varchar('create_outcome', { length: 20 }),
    createAttemptedAt: timestamp('create_attempted_at', {
      withTimezone: true,
    }),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    paidOn: date('paid_on'),
    providerPaidSyncedAt: timestamp('provider_paid_synced_at', {
      withTimezone: true,
    }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    claimIdx: index('invoices_claim_idx').on(t.claimId),
  })
);

/**
 * The client's contact in the invoice provider (migration 0048). Created
 * once with the first invoice and reused, because the Lexware key may not
 * search contacts. Per account and invoice name, so a surviving-spouse
 * claim under the same account in another name gets its own contact.
 */
export const invoiceContacts = claims.table(
  'invoice_contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    provider: varchar('provider', { length: 20 }).notNull(), // 'lexoffice'
    /** Lower-cased invoice name: the key together with user and provider. */
    customerKey: varchar('customer_key', { length: 255 }).notNull(),
    providerContactId: varchar('provider_contact_id', {
      length: 100,
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    clientIdx: uniqueIndex('invoice_contacts_client_idx').on(
      t.userId,
      t.provider,
      t.customerKey
    ),
  })
);

export const PAYOUT_LINE_KINDS = ['atlaes', 'client'] as const;
export type PayoutLineKind = (typeof PAYOUT_LINE_KINDS)[number];
/** Transfer method shown in the SEPA/SWIFT column. */
export const PAYOUT_TRANSFER_METHODS = ['SEPA', 'SWIFT'] as const;

export const payoutLines = claims.table(
  'payout_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id),
    // The client's release (payout_releases, one per E1) the line pays out.
    payoutReleaseId: uuid('payout_release_id')
      .notNull()
      .references(() => payoutReleases.id),
    fundsReceiptId: uuid('funds_receipt_id').references(() => fundsReceipts.id),
    lawFirmId: uuid('law_firm_id').references(() => lawFirms.id),
    kind: varchar('kind', { length: 10 }).notNull(),
    // Client payout route from the release step: A SEPA, B provider
    // (conversion), C SWIFT. Null on the ATLAES line.
    route: varchar('route', { length: 1 }),
    recipient: varchar('recipient', { length: 255 }).notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    account: varchar('account', { length: 100 }).notNull(),
    bic: varchar('bic', { length: 20 }),
    bank: varchar('bank', { length: 255 }),
    transferMethod: varchar('transfer_method', { length: 10 }).notNull(),
    reference: varchar('reference', { length: 140 }).notNull(),
    currency: varchar('currency', { length: 3 }),
    remarks: text('remarks'),
    // Migration 0053: a client amount over the daily limit goes out in
    // parts on separate banking days. Each part is its own line; the
    // first replaces the original, so the whole amount is never payable
    // next to its parts.
    part: integer('part').notNull().default(1),
    parts: integer('parts').notNull().default(1),
    plannedOn: date('planned_on'),
    status: varchar('status', { length: 10 }).notNull().default('open'), // 'open' | 'paid'
    paidOn: date('paid_on'),
    paidBy: uuid('paid_by').references(() => users.id),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    claimIdx: index('payout_lines_claim_idx').on(t.claimId),
    statusIdx: index('payout_lines_status_idx').on(t.lawFirmId, t.status),
    releaseKindIdx: uniqueIndex('payout_lines_release_kind_part_uq').on(
      t.payoutReleaseId,
      t.kind,
      t.part
    ),
  })
);

/**
 * Debits on the firm's transfer account outside the payout queue that use
 * the same daily limit (migration 0053), entered by the firm.
 */
export const lawFirmDebits = claims.table(
  'law_firm_debits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lawFirmId: uuid('law_firm_id')
      .notNull()
      .references(() => lawFirms.id),
    paidOn: date('paid_on').notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    note: varchar('note', { length: 200 }),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by').references(() => users.id),
  },
  (t) => ({
    firmDayIdx: index('law_firm_debits_firm_day_idx').on(t.lawFirmId, t.paidOn),
  })
);

/**
 * Small refunds the firm's yearly invoice has settled (migration 0085).
 * One row per claim, ever; what is still owed is read from the receipts
 * (services/small-refunds.ts).
 */
export const smallRefundSettlements = claims.table(
  'small_refund_settlements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    /** The year it was owed for, not the year it was settled in. */
    year: integer('year').notNull(),
    amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
    /** The law firm's invoice. */
    reference: varchar('reference', { length: 100 }).notNull(),
    settledBy: uuid('settled_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    settledAt: timestamp('settled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: uniqueIndex('small_refund_settlements_claim_uq').on(t.claimId),
  })
);

export type StatementImportRow = typeof statementImports.$inferSelect;
export type StatementLayoutRow = typeof statementLayouts.$inferSelect;
export type StatementLineRow = typeof statementLines.$inferSelect;
export type FundsReceiptRow = typeof fundsReceipts.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceContactRow = typeof invoiceContacts.$inferSelect;
export type PayoutLineRow = typeof payoutLines.$inferSelect;
