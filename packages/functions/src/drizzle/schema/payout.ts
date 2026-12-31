/**
 * Client review-and-release payout flow (platform brief 2026-09-16,
 * Part 2 §2–§4). Migration 0020.
 *
 *  - `payout_decisions`: one row per Bescheid (E2). Extracted figures,
 *    admin corrections, the objection deadline and the client's review
 *    outcome (confirmed / disputed).
 *  - `payout_customer_inputs`: what the client reported on "Report a missing
 *    period or amount" (free text + payslips), as a draft until submitted,
 *    then the internal ATLAES task carrying the objection deadline.
 *  - `payout_releases`: one row per funds event (E1). Fee split, bank
 *    details, route choice log, the signed Zahlungserklärung and its audit
 *    record. A later additional payment is a new row (new invoice, new ZE).
 *
 * The per-claim columns the law-firm payout queue reads
 * (`payout_released_at`, `payout_ze_document_id`, …) live on
 * `claims.claims` and are declared in `claims.ts`.
 */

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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { claims, claimsTable } from './claims';
import { documents, users } from './shared';

/** One row of the periods table on the Bescheid. Amounts in EUR. */
export interface PayoutDecisionPeriod {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  entgeltEur: number | null;
  contributionsEur: number | null;
}

export const DECISION_RECIPIENTS = ['law_firm', 'client', 'atlaes'] as const;
export type DecisionRecipient = (typeof DECISION_RECIPIENTS)[number];

export type AssignmentStopKind = 'wrong_case' | 'old_process' | 'returned';

export const PAYOUT_REVIEW_OUTCOMES = ['confirmed', 'disputed'] as const;
export type PayoutReviewOutcome = (typeof PAYOUT_REVIEW_OUTCOMES)[number];

/** `payout_decisions.source` of a client upload staff rejected. */
export const UPLOAD_REJECTED = 'upload_rejected';

export const payoutDecisions = claims.table(
  'payout_decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').references(() => documents.id),
    // Date the letter was received (receipt stamp). Fallback: intake
    // timestamp. Never the basis of a GPR objection deadline.
    receivedAt: date('received_at').notNull(),
    decisionDate: date('decision_date'),
    office: varchar('office', { length: 255 }),
    refundAmountEur: decimal('refund_amount_eur', { precision: 12, scale: 2 }),
    // Migration 0056. A further decision on the case: whether the stated
    // amount is the additional amount alone or the revised total, and what
    // had been awarded before. Set by staff, never guessed.
    awardBasis: varchar('award_basis', { length: 20 }), // additional | cumulative
    priorAwardEur: decimal('prior_award_eur', { precision: 12, scale: 2 }),
    // Migration 0066. The manager who recorded basis and prior award; empty
    // when someone who may not approve a difference did. Such a prior award
    // has to be the one on file (payout-flow/match-hold.ts).
    awardApprovedBy: uuid('award_approved_by'),
    periods: jsonb('periods').$type<PayoutDecisionPeriod[]>().default([]),
    // Formal objection deadline. GPR: only valid with deadlineVerifiedAt
    // (entered as verified by Vividius, never calculated; older rows hold
    // an unverified estimate). bAV: calculated, internal.
    objectionDeadline: date('objection_deadline'),
    // Migration 0050: verified by Vividius, separate from receivedAt.
    notificationDate: date('notification_date'),
    deadlineVerifiedAt: timestamp('deadline_verified_at', {
      withTimezone: true,
    }),
    deadlineVerifiedBy: uuid('deadline_verified_by'),
    // Requested review date (independent of the formal deadline).
    clientReviewBy: date('client_review_by').notNull(),
    // Raw OCR result (details, confidence, missingFields, model).
    extraction: jsonb('extraction'),
    extractionError: text('extraction_error'),
    correctedBy: uuid('corrected_by').references(() => users.id),
    correctedAt: timestamp('corrected_at', { withTimezone: true }),
    reviewOutcome: varchar('review_outcome', { length: 20 }), // PayoutReviewOutcome
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    // A1–A3 e-mail sent for this event ('A2' | 'A3' | 'none').
    notifiedKind: varchar('notified_kind', { length: 10 }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // Migration 0032 (escrow payout spec 30 Oct 2026). `receivedAt` is the
    // actual recipient's receipt date; `recipient` who that was. The
    // missing-funds timer runs from ATLAES's own receipt date. Only a
    // published decision is shown to the client; a client upload waits
    // for admin verification.
    recipient: varchar('recipient', { length: 20 }), // DecisionRecipient
    atlaesReceivedAt: date('atlaes_received_at'),
    reviewDueVerifiedAt: timestamp('review_due_verified_at', {
      withTimezone: true,
    }),
    source: varchar('source', { length: 20 }).notNull().default('admin'), // admin | client_upload | upload_rejected
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    claimIdx: index('payout_decisions_claim_id_idx').on(table.claimId),
  })
);

export const payoutCustomerInputs = claims.table(
  'payout_customer_inputs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    decisionId: uuid('decision_id').references(() => payoutDecisions.id),
    kind: varchar('kind', { length: 30 }).notNull().default('missing_periods'),
    description: text('description').notNull(),
    documentIds: jsonb('document_ids').$type<string[]>().default([]),
    objectionDeadline: date('objection_deadline'),
    status: varchar('status', { length: 20 }).notNull().default('open'), // draft | open | done
    // Migration 0051 (spec v1.5, screen 1a). A draft is the client's
    // unfinished report; staff never see it.
    noEvidence: boolean('no_evidence').notNull().default(false),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    claimIdx: index('payout_customer_inputs_claim_id_idx').on(table.claimId),
    draftUq: uniqueIndex('payout_customer_inputs_draft_uq')
      .on(table.decisionId)
      .where(sql`${table.status} = 'draft'`),
  })
);

/** Recipient account as confirmed by the client (route-specific fields). */
export interface PayoutAccount {
  accountHolder: string;
  bank: string;
  country: string; // ISO 3166-1 alpha-2
  currency: string; // ISO 4217
  iban?: string | null;
  bic?: string | null;
  accountNumber?: string | null;
  routingLabel?: string | null; // "Routing number", "IFSC", "Sort code", "BSB", …
  routingValue?: string | null;
  /** Conversion route extras some currencies need (owner routing file). */
  taxId?: string | null;
  phone?: string | null;
  /** Release step v1.5 (services/payout-flow/release-methods.ts). */
  accountType?: string | null;
  region?: string | null;
  postalCode?: string | null;
  /** SWIFT only: the bank's address. */
  bankAddress?: {
    street: string;
    city: string;
    postalCode: string | null;
    region: string | null;
  } | null;
}

/**
 * Managed conversion as shown to the client (spec v1.5, 3, and the addendum
 * of 21 Dec 2026): the agreed cost, plus an illustration where a current
 * reference rate exists. Without one the illustration is null: none shown.
 */
export interface PayoutQuote {
  currency: string;
  /** Euro amount the whole calculation is based on. */
  amountEur: number;
  /** The agreed cost, part of what the client signs. */
  tier: number;
  costEur: number;
  /** Illustration: all set or all null. */
  source: 'ECB' | null;
  /** Date of the reference rate (YYYY-MM-DD). */
  rateDate: string | null;
  /** When we fetched the rate (rows before the addendum lack it). */
  retrievedAt?: string | null;
  /** Units of `currency` per euro, before and after the conversion cost. */
  referenceRate: number | null;
  clientRate: number | null;
  /** Rounded to the currency's minor unit. */
  estimate: number | null;
  quotedAt: string;
  pricingVersion: string;
}

/** Where the client wants the refund, before bank details (0052). */
export interface PayoutRouting {
  destination: { country: string; currency: string };
  /** Staff verified managed conversion for this country and currency. */
  cleared?: {
    country: string;
    currency: string;
    by: string;
    at: string;
  } | null;
}

/** What the client saw when choosing the route (brief Part 2 §3, last bullet). */
export interface PayoutRouteChoiceLog {
  option: 1 | 2 | 3;
  route: 'A' | 'B' | 'C';
  currency: string;
  amountAvailableEur: number;
  costRate: number | null; // option 2 only
  costEur: number | null;
  estimatedTargetAmount: number | null;
  referenceRate: number | null;
  referenceRateDate: string | null;
  shownAt: string; // ISO timestamp
  disclosureVersion: string;
  /** Managed conversion: the estimate the client saw. */
  quote?: PayoutQuote | null;
  /**
   * The same terms with an earlier illustration, newest first: a client who
   * is reading that version can still sign it.
   */
  earlierQuotes?: PayoutQuote[];
  /** SWIFT: when the client confirmed the account can receive euros. */
  eurReceiptConfirmedAt?: string | null;
}

export interface PayoutReviewReason {
  kind: 'bank_details_changed' | 'holder_not_client' | 'country_mismatch';
  detail: string;
}

export type PayoutCompletionReason = 'receipt_confirmed' | 'no_issue_reported';

/** How a payout was completed; kept as it was, also after a later report. */
export interface PayoutCompletion {
  /** Final transfer to the beneficiary. */
  dispatchedOn: string | null;
  /** 'no_issue_reported': the day the rule was met, and what it looked at. */
  dueOn?: string;
  expectedArrival?: string | null;
  workingDays?: number;
  /** 'receipt_confirmed': who said so and how. */
  by?: 'client' | 'staff';
  source?: string | null;
  actorId?: string | null;
  /** The client confirmed after the payout was already completed. */
  confirmedLater?: { at: string; by: 'client' | 'staff'; source: string };
}

export const PAYOUT_RELEASE_STATUSES = ['open', 'signed', 'cancelled'] as const;
export type PayoutReleaseStatus = (typeof PAYOUT_RELEASE_STATUSES)[number];

export const payoutReleases = claims.table(
  'payout_releases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    // E1: authoritative figures from the statement line.
    amountReceivedEur: decimal('amount_received_eur', {
      precision: 12,
      scale: 2,
    }).notNull(),
    valueDate: date('value_date').notNull(),
    statementReference: text('statement_reference'),
    fundsRecordedAt: timestamp('funds_recorded_at', {
      withTimezone: true,
    }).defaultNow(),
    // Fee split (drv-pack/fee.ts computeFeeSplit) frozen at E1.
    feeEur: decimal('fee_eur', { precision: 12, scale: 2 }).notNull(),
    feeCapped: boolean('fee_capped').notNull().default(false),
    smallRefund: boolean('small_refund').notNull().default(false),
    lawFirmFeeEur: decimal('law_firm_fee_eur', {
      precision: 12,
      scale: 2,
    }).notNull(),
    atlaesShareEur: decimal('atlaes_share_eur', {
      precision: 12,
      scale: 2,
    }).notNull(),
    clientAmountEur: decimal('client_amount_eur', {
      precision: 12,
      scale: 2,
    }).notNull(),
    // Migration 0111: lost on returned payments and not covered by ATLAES;
    // what the client gets is clientAmountEur minus this (payout-flow/due.ts).
    returnShortfallEur: decimal('return_shortfall_eur', {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default('0'),
    // Deregistration surcharge included in fee/ATLAES share (migration 0028).
    deregistrationSurchargeEur: decimal('deregistration_surcharge_eur', {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default('0'),
    // Migration 0056. Additional refund: the payout before this one and
    // the fees charged by then, which this split was reconciled against.
    previousReleaseId: uuid('previous_release_id').references(
      (): AnyPgColumn => payoutReleases.id
    ),
    priorFees: jsonb('prior_fees').$type<{
      percentageFee: number;
      lawFirmFee: number;
      deregistration: number;
    }>(),
    // Migration 0129: rate and cap of the mandate, frozen with the split.
    // NULL: the standard terms (payout-flow/config.ts).
    feeConfig: jsonb('fee_config').$type<{ rate: number; capEur: number }>(),
    // Lexoffice invoice number (invoicing stream); required before signing.
    invoiceNumber: varchar('invoice_number', { length: 50 }),
    // Client's confirmation.
    account: jsonb('account').$type<PayoutAccount>(),
    accountConfirmedAt: timestamp('account_confirmed_at', {
      withTimezone: true,
    }),
    route: varchar('route', { length: 1 }), // 'A' SEPA | 'B' SummitFX | 'C' SWIFT
    routeChoice: jsonb('route_choice').$type<PayoutRouteChoiceLog>(),
    // Migration 0052: destination chosen on screen 3.
    routing: jsonb('routing').$type<PayoutRouting>(),
    reviewRequired: boolean('review_required').notNull().default(false),
    reviewReasons: jsonb('review_reasons')
      .$type<PayoutReviewReason[]>()
      .default([]),
    reviewClearedAt: timestamp('review_cleared_at', { withTimezone: true }),
    reviewClearedBy: uuid('review_cleared_by').references(() => users.id),
    // Signed Zahlungserklärung.
    status: varchar('status', { length: 20 }).notNull().default('open'),
    zeDocumentNumber: varchar('ze_document_number', { length: 40 }),
    zeDocumentId: uuid('ze_document_id').references(() => documents.id),
    zeS3Key: varchar('ze_s3_key', { length: 500 }),
    zeSha256: varchar('ze_sha256', { length: 64 }),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signerIp: varchar('signer_ip', { length: 64 }),
    auditRecord: jsonb('audit_record'),
    // A1–A3 e-mail sent for this event ('A1' | 'A3' | 'none').
    notifiedKind: varchar('notified_kind', { length: 10 }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // Migration 0032. First payout invitation (E1A/E1C): reminders and the
    // 30-day follow-up count from here.
    invitedAt: timestamp('invited_at', { withTimezone: true }),
    // Migration 0049 (spec v1.5): the decision this release pays out and
    // when it was matched to the credit ('auto', 'backfill' or the admin's
    // id). A GPR release stays closed to the client until matched.
    decisionId: uuid('decision_id').references(() => payoutDecisions.id),
    matchedAt: timestamp('matched_at', { withTimezone: true }),
    matchedBy: varchar('matched_by', { length: 40 }),
    // Migration 0066. The decision and these funds differed: only a manager
    // may match them, also after a correction (payout-flow/match-hold.ts).
    // Counts while unmatched; held_by is null for an automatic check.
    matchHeldAt: timestamp('match_held_at', { withTimezone: true }),
    matchHeldBy: uuid('match_held_by'),
    matchHeldReason: text('match_held_reason'),
    // A match by hand: the reason and a document of the case behind it.
    matchNote: text('match_note'),
    matchEvidenceDocumentId: uuid('match_evidence_document_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    // Route B: the TransferMate onward payment (the law firm's transfer to
    // the collection account is only the funding).
    onwardAmount: decimal('onward_amount', { precision: 14, scale: 2 }),
    onwardCurrency: varchar('onward_currency', { length: 3 }),
    onwardTransferDate: date('onward_transfer_date'),
    onwardReceiptDocumentId: uuid('onward_receipt_document_id').references(
      () => documents.id
    ),
    onwardRecordedAt: timestamp('onward_recorded_at', { withTimezone: true }),
    onwardRecordedBy: uuid('onward_recorded_by'),
    // Expected arrival at the client's bank (E5 runs from here).
    expectedArrivalDate: date('expected_arrival_date'),
    // Migration 0053. "Priority payout requested", set by staff for this
    // payout only. It changes no order, limit or check.
    priorityRequestedAt: timestamp('priority_requested_at', {
      withTimezone: true,
    }),
    priorityRequestedBy: uuid('priority_requested_by').references(
      () => users.id
    ),
    priorityReason: varchar('priority_reason', { length: 300 }),
    // Migration 0054. Told to the client in place of the usual estimate:
    // why it takes longer and when the next update comes.
    delayReason: varchar('delay_reason', { length: 300 }),
    delayUpdateBy: date('delay_update_by'),
    delaySetAt: timestamp('delay_set_at', { withTimezone: true }),
    delaySetBy: uuid('delay_set_by'),
    receiptStatus: varchar('receipt_status', { length: 20 }), // confirmed | not_received
    receiptStatusAt: timestamp('receipt_status_at', { withTimezone: true }),
    // Migration 0086 (payout-flow/bank-change.ts). Set while a release hold
    // is open: no transfer, whatever the release's status.
    heldAt: timestamp('held_at', { withTimezone: true }),
    // Migration 0109 (payout-flow/wrong-assignment.ts). The credit may belong
    // to somebody else, or was paid before: closed to the client, no
    // invitation, invoice, signature or transfer until a manager decided.
    assignmentStoppedAt: timestamp('assignment_stopped_at', {
      withTimezone: true,
    }),
    assignmentStopKind: varchar('assignment_stop_kind', {
      length: 20,
    }).$type<AssignmentStopKind>(),
    assignmentStopReason: text('assignment_stop_reason'),
    /** A transfer may be under way without a record. */
    assignmentStopUncertain: boolean('assignment_stop_uncertain')
      .notNull()
      .default(false),
    // Signed instructions so far plus the current one; above 1 the earlier
    // ones are in payout_instructions.
    instructionVersion: integer('instruction_version').notNull().default(1),
    // The client has to sign again since; reminders count from here.
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    // The SummitFX list with this instruction's account was last downloaded.
    providerListedAt: timestamp('provider_listed_at', { withTimezone: true }),
    // Migration 0087 (payout-flow/completion.ts).
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completionReason: varchar('completion_reason', {
      length: 20,
    }).$type<PayoutCompletionReason>(),
    completion: jsonb('completion').$type<PayoutCompletion>(),
    // Invited before the reminders on days 3, 7 and 14 (also 0087).
    oldReminders: boolean('old_reminders').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    claimIdx: index('payout_releases_claim_id_idx').on(table.claimId),
    statusIdx: index('payout_releases_status_idx').on(table.status),
  })
);

/**
 * Evidence of a transfer to the client (migration 0054). Private until
 * staff publish it; a withdrawn one stays on file.
 */
export const payoutConfirmations = claims.table(
  'payout_confirmations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    part: integer('part').notNull().default(1),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    // As shown on the document.
    amount: decimal('amount', { precision: 14, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    reference: varchar('reference', { length: 140 }).notNull(),
    transferDate: date('transfer_date').notNull(),
    rate: decimal('rate', { precision: 18, scale: 8 }),
    chargesEur: decimal('charges_eur', { precision: 12, scale: 2 }),
    uploadedBy: uuid('uploaded_by'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by'),
    /** v1.6 §7: published as proof of payment in an investigation (0060). */
    proof: boolean('proof').notNull().default(false),
  },
  (t) => ({
    releasePartUq: uniqueIndex('payout_confirmations_release_part_uq')
      .on(t.releaseId, t.part)
      .where(sql`${t.withdrawnAt} IS NULL`),
    shaIdx: index('payout_confirmations_sha_idx').on(t.sha256),
  })
);

/**
 * The client's Payment Summary / Exchange & Payment Summary (migration
 * 0060, payout handover v1.6). The platform writes it once the transfer
 * to the client is recorded. One live version per payout; a replacement
 * withdraws the old one, which stays on file.
 */
export const PAYOUT_SUMMARY_STATUSES = [
  'pending',
  'ready',
  'failed',
  'withdrawn',
] as const;
export type PayoutSummaryStatus = (typeof PAYOUT_SUMMARY_STATUSES)[number];

export const payoutSummaries = claims.table(
  'payout_summaries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    // 'payment' (direct SEPA/SWIFT) | 'exchange_payment' (managed FX)
    kind: varchar('kind', { length: 20 }).notNull(),
    dispatchedOn: date('dispatched_on').notNull(),
    documentId: uuid('document_id').references(() => documents.id),
    fileName: varchar('file_name', { length: 80 }).notNull(),
    status: varchar('status', { length: 20 })
      .$type<PayoutSummaryStatus>()
      .notNull()
      .default('pending'),
    error: text('error'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by'),
    withdrawnReason: varchar('withdrawn_reason', { length: 300 }),
  },
  (t) => ({
    releaseVersionUq: uniqueIndex('payout_summaries_release_version_uq').on(
      t.releaseId,
      t.version
    ),
    liveUq: uniqueIndex('payout_summaries_live_uq')
      .on(t.releaseId)
      .where(sql`${t.status} IN ('pending', 'ready', 'failed')`),
  })
);

export const payoutDecisionsRelations = relations(
  payoutDecisions,
  ({ one }) => ({
    claim: one(claimsTable, {
      fields: [payoutDecisions.claimId],
      references: [claimsTable.id],
    }),
    document: one(documents, {
      fields: [payoutDecisions.documentId],
      references: [documents.id],
    }),
  })
);

export const payoutReleasesRelations = relations(payoutReleases, ({ one }) => ({
  claim: one(claimsTable, {
    fields: [payoutReleases.claimId],
    references: [claimsTable.id],
  }),
  zeDocument: one(documents, {
    fields: [payoutReleases.zeDocumentId],
    references: [documents.id],
  }),
}));

export const payoutCustomerInputsRelations = relations(
  payoutCustomerInputs,
  ({ one }) => ({
    claim: one(claimsTable, {
      fields: [payoutCustomerInputs.claimId],
      references: [claimsTable.id],
    }),
    decision: one(payoutDecisions, {
      fields: [payoutCustomerInputs.decisionId],
      references: [payoutDecisions.id],
    }),
  })
);
