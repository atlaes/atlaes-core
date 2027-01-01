import {
  boolean,
  date,
  index,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { clientContactLog } from './client-updates';
import { users } from './shared';

/**
 * Which pension office had a claim when (migration 0158, launch task 136).
 * GPR claims only. Written and read through services/office-times.
 */
export const claimOfficeChanges = claims.table(
  'claim_office_changes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** `staff`: the office was saved on the case; that is no transfer. */
    kind: varchar('kind', { length: 10 })
      .notNull()
      .$type<'transfer' | 'staff'>(),
    office: varchar('office', { length: 255 }),
    /** On the case before; null: not known. */
    previousOffice: varchar('previous_office', { length: 255 }),
    effectiveOn: date('effective_on').notNull(),
    /** Date of the transfer letter, of the contact, or of the entry. */
    datedBy: varchar('dated_by', { length: 10 })
      .notNull()
      .$type<'letter' | 'contact' | 'entry'>(),
    /** The transfer in the contact history; deleted with it. */
    contactId: uuid('contact_id').references(() => clientContactLog.id, {
      onDelete: 'cascade',
    }),
    /** Rebuilt from this log entry. */
    auditLogId: uuid('audit_log_id'),
    /** Rebuilt by the migration from older records. */
    rebuilt: boolean('rebuilt').notNull().default(false),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('claim_office_changes_claim_idx').on(
      t.claimId,
      t.recordedAt
    ),
    contactUq: uniqueIndex('claim_office_changes_contact_uq').on(t.contactId),
    auditUq: uniqueIndex('claim_office_changes_audit_uq').on(t.auditLogId),
  })
);
export type ClaimOfficeChangeRow = typeof claimOfficeChanges.$inferSelect;
