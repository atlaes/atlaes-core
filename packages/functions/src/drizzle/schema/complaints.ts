import {
  type AnyPgColumn,
  date,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  ComplaintChannel,
  ComplaintDecision,
  ComplaintStatus,
  ProofKind,
} from '../../utils/complaints';
import { claims, claimsTable } from './claims';
import { clientContactLog } from './client-updates';
import { documents, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const user = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });
const file = (name: string) =>
  uuid(name).references(() => documents.id, { onDelete: 'set null' });
const contact = (name: string) =>
  uuid(name).references(() => clientContactLog.id, { onDelete: 'set null' });

/**
 * A manager's decision about a complaint to the pension office over the
 * delay (migration 0134, launch task 69), and what followed. One row per
 * decision; "no complaint" is one too. Internal: nothing of it is in the
 * client's account. No objection: those are in drv_rejections.
 */
export const officeComplaints = claims.table(
  'office_complaints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    decision: varchar('decision', { length: 10 })
      .notNull()
      .$type<ComplaintDecision>(),
    status: varchar('status', { length: 20 })
      .notNull()
      .$type<ComplaintStatus>(),
    reason: text('reason').notNull(),
    /** Entries of the contact history and letters the decision rests on. */
    contactIds: jsonb('contact_ids').notNull().default([]).$type<string[]>(),
    letterIds: jsonb('letter_ids').notNull().default([]).$type<string[]>(),
    /** The complaint sent before this decision. */
    followsId: uuid('follows_id').references(
      (): AnyPgColumn => officeComplaints.id,
      { onDelete: 'set null' }
    ),
    decidedBy: user('decided_by'),
    decidedAt: at('decided_at').notNull().defaultNow(),

    proofKind: varchar('proof_kind', { length: 30 }).$type<ProofKind>(),
    proofDocumentId: file('proof_document_id'),
    /** What was submitted. */
    contentDocumentId: file('content_document_id'),
    proofBy: user('proof_by'),
    proofAt: at('proof_at'),

    /** The office responsible when it was sent; a transfer leaves it. */
    office: varchar('office', { length: 255 }),
    officeReference: varchar('office_reference', { length: 200 }),
    channel: varchar('channel', { length: 20 }).$type<ComplaintChannel>(),
    sentOn: date('sent_on'),
    sentRecordedBy: user('sent_recorded_by'),
    sentRecordedAt: at('sent_recorded_at'),
    /** Its entry in the contact history. */
    contactId: contact('contact_id'),

    /** The office named no next step: back to a manager. */
    returnedAt: at('returned_at'),
    returnedBy: user('returned_by'),
    returnContactId: contact('return_contact_id'),

    withdrawnAt: at('withdrawn_at'),
    withdrawnBy: user('withdrawn_by'),
    withdrawnReason: text('withdrawn_reason'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    claimIdx: index('office_complaints_claim_idx').on(t.claimId, t.decidedAt),
    contactUq: uniqueIndex('office_complaints_contact_uq').on(t.contactId),
    openUq: uniqueIndex('office_complaints_open_uq')
      .on(t.claimId)
      .where(sql`${t.status} = 'decided' and ${t.decision} = 'file'`),
  })
);
export type OfficeComplaintRow = typeof officeComplaints.$inferSelect;
