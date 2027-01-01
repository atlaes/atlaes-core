/**
 * Escrow payout e-mails and admin follow-ups (migration 0036, owner spec
 * 30 Oct 2026, services/payout-emails).
 *
 *  - `payout_email_log`: one row per milestone and business event. The
 *    unique `event_key` (e.g. `E1A:<releaseId>`, `E2A:<releaseId>:7`) is
 *    claimed before sending, so a repeated event or an edited template
 *    never resends a completed milestone. A failed send deletes its row
 *    and the next run retries.
 *  - `payout_tasks`: admin tasks the timers and events open (missing
 *    funds, missing decision, overdue review, incomplete transfer record,
 *    …). `dedupe_key` keeps one task per case event.
 */

import {
  boolean,
  date,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';

export const payoutEmailLog = claims.table(
  'payout_email_log',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id'),
    template: varchar('template', { length: 10 }).notNull(),
    eventKey: varchar('event_key', { length: 200 }).notNull(),
    templateVersion: varchar('template_version', { length: 20 }).notNull(),
    recipient: varchar('recipient', { length: 255 }).notNull(),
    bcc: varchar('bcc', { length: 255 }),
    status: varchar('status', { length: 20 }).notNull().default('sending'), // sending | sent
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    eventKeyUq: uniqueIndex('payout_email_log_event_key_uq').on(t.eventKey),
    claimIdx: index('payout_email_log_claim_idx').on(t.claimId),
  })
);

export const PAYOUT_TASK_KINDS = [
  'missing_funds',
  'missing_decision',
  'review_late_document',
  'review_overdue',
  'review_issue',
  'no_signature',
  // Matched payout, but the claim is rejected or the client withdrew.
  'ended_claim_payout',
  // Task 110: a payout customer is ready; a person sends the invitation.
  'invite_payout_customer',
  'transfer_record_incomplete',
  'payment_not_received',
  'email_fields_missing',
  'decision_upload',
  // Spec v1.5 §4: formal objection deadline of a DRV decision.
  'deadline_unverified',
  'deadline_short',
  'deadline_passed',
  // Spec v1.5 screen 1: periods on file do not add up to the amount.
  'periods_check',
  // Spec v1.5 screen 2: the fee split does not add up or match the invoice.
  'figures_check',
  // Spec v1.5 screen 3: coverage or bank fields of a payout method unclear.
  'payout_options_check',
  // Spec v1.5 part C: the law firm took back a recorded transfer.
  'transfer_corrected',
  // Spec v1.5 screens 5 and 6: preparation after the signature.
  'preparation_check',
  'delay_update_due',
  'confirmation_pending',
  // Handover v1.6: the transfer went out, the payment summary is not saved.
  'summary_pending',
  // Spec v1.5 part C: decision and credit are both there, not matched.
  'award_mismatch',
  // Matched, but a newer decision waits for its check: nobody is invited.
  'newer_unchecked',
  // Launch handover ch. 08: a bank change after signing waits for staff.
  'bank_change_hold',
  // The law firm marked a stopped or replaced transfer as paid.
  'transfer_reported',
  // Launch ch. 08: a transfer was refused for the firm's day limit.
  'transfer_over_limit',
  // Launch ch. 09: a payment came back (returned-payments.ts).
  'payment_returned',
  // Launch ch. 08: the confirmation document could not be written.
  'confirmation_failed',
  // Launch handover ch. 07 (payout-flow/wrong-assignment.ts): a manager
  // decides, and the client who was told wrongly hears from us.
  'assignment_stopped',
  'wrong_payment_told',
  // Ch. 13 (old-process): the sender paid a refund a second time.
  'return_to_sender',
  // Taken off the case after the fee was transferred (wrong-assignment.ts).
  'fee_owed_back',
  // An e-mail to the client was cut off while it was sent (stuck.ts).
  'email_stuck',
] as const;
export type PayoutTaskKind = (typeof PAYOUT_TASK_KINDS)[number];

/** Deadline alerts: also mailed to the law firm, never to the client. */
export const DEADLINE_TASK_KINDS = [
  'deadline_unverified',
  'deadline_short',
  'deadline_passed',
] as const satisfies readonly PayoutTaskKind[];

export const payoutTasks = claims.table(
  'payout_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id'),
    kind: varchar('kind', { length: 40 }).notNull(), // PayoutTaskKind
    dedupeKey: varchar('dedupe_key', { length: 200 }).notNull(),
    urgent: boolean('urgent').notNull().default(false),
    detail: text('detail'),
    status: varchar('status', { length: 10 }).notNull().default('open'), // open | done
    // Migration 0055: told to the team lead (missing refund documents).
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by'),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    dedupeUq: uniqueIndex('payout_tasks_dedupe_key_uq').on(t.dedupeKey),
    statusIdx: index('payout_tasks_status_idx').on(t.status),
  })
);

/**
 * Migration 0055: what staff did about a missing Bescheid or payment
 * (services/payout-flow/refund-documents.ts). Append-only; the latest
 * entry counts. Never seen by the client.
 */
export const refundFollowUps = claims.table(
  'refund_follow_ups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    itemKey: varchar('item_key', { length: 200 }).notNull(),
    action: varchar('action', { length: 1000 }),
    owner: varchar('owner', { length: 100 }),
    nextFollowUpOn: date('next_follow_up_on'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('refund_follow_ups_claim_idx').on(t.claimId),
  })
);

export type PayoutEmailLogRow = typeof payoutEmailLog.$inferSelect;
export type PayoutTaskRow = typeof payoutTasks.$inferSelect;
