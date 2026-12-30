/**
 * "Handled outside platform" (handover v1.2 ch. 05), migration 0080: a DRV
 * letter or a statement line that belongs to a case outside the platform.
 * It records who took it over, nothing more: no claim, booking, message or
 * invoice follows from it. The item itself has the status 'outside'. One
 * row per item is in force; reversed ones stay as history.
 */

import { sql } from 'drizzle-orm';
import {
  date,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims } from './claims';
import { lawFirmLetters } from './law-firm-letters';
import { statementLines } from './payout-queue';
import { users } from './shared';

const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

export const outsideHandoffs = claims.table(
  'outside_handoffs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** Exactly one of the two is set (check in the migration). */
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'cascade',
    }),
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id,
      { onDelete: 'cascade' }
    ),
    externalReference: varchar('external_reference', { length: 200 }).notNull(),
    responsiblePerson: varchar('responsible_person', { length: 200 }).notNull(),
    /** Also a day that has passed. Null: none, with the reason. */
    deadline: date('deadline'),
    noDeadlineReason: text('no_deadline_reason'),
    handoffNote: text('handoff_note').notNull(),
    /** Letters: the state to go back to when it is reversed. */
    previous: jsonb('previous').$type<{
      status: string;
      nextStepStatus: string | null;
    }>(),
    createdBy: staff('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: staff('acknowledged_by'),
    acknowledgedNote: text('acknowledged_note'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversedBy: staff('reversed_by'),
    reversedReason: text('reversed_reason'),
  },
  (t) => ({
    letterUq: uniqueIndex('outside_handoffs_letter_uq')
      .on(t.letterId)
      .where(sql`${t.reversedAt} is null`),
    lineUq: uniqueIndex('outside_handoffs_line_uq')
      .on(t.statementLineId)
      .where(sql`${t.reversedAt} is null`),
  })
);

export type OutsideHandoffRow = typeof outsideHandoffs.$inferSelect;
