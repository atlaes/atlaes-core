import {
  type AnyPgColumn,
  boolean,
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
import { sql } from 'drizzle-orm';
import type {
  Disposition,
  NextAction,
  RejectionReason,
} from '../../utils/rejections';
import { claims, claimsTable } from './claims';
import { lawFirmLetters } from './law-firm-letters';
import { documents, users } from './shared';

export type RejectionState =
  /** The reading found rejection wording; nobody has confirmed it. */
  | 'possible'
  /** A person read the letter and recorded the rejection. */
  | 'recorded'
  /** A person found that it is none. */
  | 'dismissed';

/**
 * A rejection by the pension office (migration 0107, launch handover ch.
 * 06): what was decided, what happens next, and the objection deadline,
 * which lives here and not on the claim's status, so that nothing that
 * happens to the claim can hide it. One row per letter; internal until the
 * message to the client was sent (drvRejectionMessages).
 */
export const drvRejections = claims.table(
  'drv_rejections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** The letter with the decision; the row outlives it. */
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** Null while the letter is not matched to a claim. */
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    state: varchar('state', { length: 20 }).notNull().$type<RejectionState>(),
    /** Goes up with every change of the record; a stale page is refused. */
    version: integer('version').notNull().default(1),

    decisionDate: date('decision_date'),
    officeReference: varchar('office_reference', { length: 200 }),
    /** The application that was rejected: posted on, reference. */
    filedOn: date('filed_on'),
    filingReference: varchar('filing_reference', { length: 200 }),
    reason: varchar('reason', { length: 40 }).$type<RejectionReason>(),
    reasonNote: text('reason_note'),
    nextAction: varchar('next_action', { length: 40 }).$type<NextAction>(),
    nextActionNote: text('next_action_note'),
    ownerId: uuid('owner_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    nextDate: date('next_date'),
    /** Next action "schedule resubmission": the checked earliest date. */
    resubmitFrom: date('resubmit_from'),
    /** Next action "request evidence": what the client is asked for. */
    neededFromClient: text('needed_from_client'),
    /** The claim may be closed when the explanation is sent. */
    closingApprovedBy: uuid('closing_approved_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    closingApprovedAt: timestamp('closing_approved_at', {
      withTimezone: true,
    }),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }),
    dismissedReason: text('dismissed_reason'),
    /** Dismissed as another copy of this recorded decision. */
    duplicateOf: uuid('duplicate_of').references(
      (): AnyPgColumn => drvRejections.id,
      { onDelete: 'set null' }
    ),

    /** Entered by a person, never calculated. */
    notificationDate: date('notification_date'),
    objectionDeadline: date('objection_deadline'),
    deadlineVerifiedAt: timestamp('deadline_verified_at', {
      withTimezone: true,
    }),
    deadlineVerifiedBy: uuid('deadline_verified_by').references(
      () => users.id,
      { onDelete: 'set null' }
    ),

    disposition: varchar('disposition', { length: 30 }).$type<Disposition>(),
    dispositionReason: text('disposition_reason'),
    dispositionAt: timestamp('disposition_at', { withTimezone: true }),
    dispositionBy: uuid('disposition_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** The day the law firm really filed the objection, with the proof. */
    objectionFiledOn: date('objection_filed_on'),
    objectionEvidenceId: uuid('objection_evidence_id').references(
      () => documents.id,
      { onDelete: 'set null' }
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    letterUq: uniqueIndex('drv_rejections_letter_uq').on(t.letterId),
    claimIdx: index('drv_rejections_claim_idx').on(t.claimId, t.createdAt),
  })
);
export type DrvRejectionRow = typeof drvRejections.$inferSelect;

/** Append-only history: who recorded or changed what. */
export const drvRejectionEvents = claims.table(
  'drv_rejection_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rejectionId: uuid('rejection_id')
      .notNull()
      .references(() => drvRejections.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 40 }).notNull(),
    /** The values as saved. */
    details: jsonb('details').$type<Record<string, unknown>>(),
    /** Null: the platform. */
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    rejectionIdx: index('drv_rejection_events_rejection_idx').on(
      t.rejectionId,
      t.createdAt
    ),
  })
);

export type RejectionMessageStatus =
  | 'draft'
  /** The e-mail is on its way, or nobody knows whether it went out. */
  | 'sending'
  /** Sent, and with it visible in the client's account. */
  | 'sent'
  /** Was sent; the entry behind it was wrong and the account says so. */
  | 'withdrawn'
  /** Refused at the sending: what it says is no longer true. */
  | 'outdated'
  /** Another draft took its place before it was sent. */
  | 'replaced';

/**
 * The explanation for the client (migration 0108): e-mail, text in the
 * account, the pension office's PDF and the next step, released together.
 * A sent row is the publication; its texts never change.
 */
export const drvRejectionMessages = claims.table(
  'drv_rejection_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rejectionId: uuid('rejection_id')
      .notNull()
      .references(() => drvRejections.id, { onDelete: 'cascade' }),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** The version of the record the draft was written from. */
    rejectionVersion: integer('rejection_version').notNull(),
    /** Goes up with every edit. */
    version: integer('version').notNull().default(1),
    /** services/drv-rejections/texts.ts */
    kind: varchar('kind', { length: 40 }).notNull(),
    textVersion: varchar('text_version', { length: 40 }).notNull(),
    status: varchar('status', { length: 20 })
      .notNull()
      .default('draft')
      .$type<RejectionMessageStatus>(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    accountHeading: text('account_heading').notNull(),
    accountBody: text('account_body').notNull(),
    /** The day the client is promised news by. */
    promisedDate: date('promised_date'),
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** Sending closes the claim. */
    closesClaim: boolean('closes_claim').notNull().default(false),
    /** The last attempt that failed, for staff. */
    lastError: text('last_error'),
    sendingAt: timestamp('sending_at', { withTimezone: true }),
    sentTo: varchar('sent_to', { length: 255 }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Its copy in the list of client updates. */
    clientUpdateTaskId: uuid('client_update_task_id'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('drv_rejection_messages_claim_idx').on(t.claimId, t.sentAt),
    /** One draft at a time, so a retry sends the same one. */
    openUq: uniqueIndex('drv_rejection_messages_open_uq')
      .on(t.rejectionId)
      .where(sql`${t.status} in ('draft', 'sending')`),
  })
);
export type DrvRejectionMessageRow = typeof drvRejectionMessages.$inferSelect;
