import {
  boolean,
  date,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { clientContactLog, clientUpdateTasks } from './client-updates';
import { lawFirmLetters } from './law-firm-letters';
import { shared, users } from './shared';
import { staffTasks } from './staff-tasks';

/**
 * What a call to the pension office adds to its row in
 * claims.client_contact_log (migration 0077): one row per call logged in the
 * caller workspace. The contact row stays the history everyone reads.
 * Written by services/office-calls only.
 */
export const officeCallLog = claims.table(
  'office_call_log',
  {
    contactId: uuid('contact_id')
      .primaryKey()
      .references(() => clientContactLog.id, { onDelete: 'cascade' }),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    // Made by the screen once per form: a second save is the first one.
    requestId: uuid('request_id').notNull(),
    // The call this was: its staff task, or the office action without one.
    taskId: uuid('task_id').references(() => staffTasks.id, {
      onDelete: 'set null',
    }),
    actionId: varchar('action_id', { length: 100 }),
    reached: boolean('reached').notNull(),
    personReached: varchar('person_reached', { length: 200 }),
    // Proposed for the client update. Internal: the contact's summary_en is
    // shown in the client's account, this is not.
    clientNote: text('client_note'),
    // This entry corrects an earlier one, which stays in the history.
    correctsContactId: uuid('corrects_contact_id').references(
      () => clientContactLog.id,
      { onDelete: 'set null' }
    ),
    // The next follow-up set with this call.
    nextDue: date('next_due'),
    // The client service task created with it.
    customerTaskId: uuid('customer_task_id').references(() => staffTasks.id, {
      onDelete: 'set null',
    }),
    // Migration 0103. The enquiry this try belonged to (`CallItem.key`; the
    // planned call's, for one that had none), and the number of the failed
    // try in a row. Null: reached, or logged before the count began.
    enquiryKey: varchar('enquiry_key', { length: 120 }),
    failedInRow: integer('failed_in_row'),
    // The case manager's task to decide on a letter to the office.
    letterTaskId: uuid('letter_task_id').references(() => staffTasks.id, {
      onDelete: 'set null',
    }),
    // What the caller proposed for the client: now | next | none.
    clientUpdate: varchar('client_update', { length: 10 }),
    // "now": the task that tells the case manager.
    updateTaskId: uuid('update_task_id').references(() => staffTasks.id, {
      onDelete: 'set null',
    }),
    // The sent client update that followed; null: the client was not told.
    toldInTaskId: uuid('told_in_task_id').references(
      () => clientUpdateTasks.id,
      { onDelete: 'set null' }
    ),
    loggedBy: uuid('logged_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    requestUq: uniqueIndex('office_call_log_request_uq').on(t.requestId),
    claimIdx: index('office_call_log_claim_idx').on(t.claimId, t.createdAt),
    taskIdx: index('office_call_log_task_idx').on(t.taskId),
    enquiryIdx: index('office_call_log_enquiry_idx').on(
      t.enquiryKey,
      t.createdAt
    ),
  })
);

/** Time and agreement of a call task; a task without a row is flexible. */
export const officeCallPlans = claims.table('office_call_plans', {
  taskId: uuid('task_id')
    .primaryKey()
    .references(() => staffTasks.id, { onDelete: 'cascade' }),
  // Berlin time, HH:MM.
  time: varchar('time', { length: 5 }),
  // Agreed with the office: nothing moves it but a person.
  agreed: boolean('agreed').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Directory of the pension offices (migration 0078): what is shared by all
 * cases of an office. People and direct lines belong to the case below.
 */
export const pensionOffices = shared.table(
  'pension_offices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // CarrierId of services/drv-pack/register.ts; null for one added here.
    code: varchar('code', { length: 10 }),
    name: varchar('name', { length: 255 }).notNull(),
    hotline: varchar('hotline', { length: 60 }),
    phoneHours: text('phone_hours'),
    // Internal: never shown to a client or the law firm.
    notes: text('notes'),
    active: boolean('active').notNull().default(true),
    // Who last checked the number and the hours, and when.
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by').references(() => users.id, {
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
    nameUq: uniqueIndex('pension_offices_name_uq').on(t.name),
    // Names can change; this is what the seed goes by.
    codeUq: uniqueIndex('pension_offices_code_uq').on(t.code),
  })
);

/**
 * Who handles this case at which office. Rows are only added: the current
 * contact is the one with the latest event date, so that a letter filed late
 * never takes the place of a newer transfer.
 */
export const officeCaseContacts = claims.table(
  'office_case_contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    office: varchar('office', { length: 255 }),
    name: varchar('name', { length: 200 }),
    directLine: varchar('direct_line', { length: 60 }),
    extension: varchar('extension', { length: 20 }),
    source: varchar('source', { length: 10 }).notNull(), // call | letter | manual
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    contactId: uuid('contact_id').references(() => clientContactLog.id, {
      onDelete: 'set null',
    }),
    // When it was true: the day of the call or the date of the letter.
    eventDate: date('event_date').notNull(),
    confirmedBy: uuid('confirmed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('office_case_contacts_claim_idx').on(
      t.claimId,
      t.eventDate
    ),
    letterUq: uniqueIndex('office_case_contacts_letter_uq').on(
      t.claimId,
      t.letterId
    ),
  })
);

export type PensionOfficeRow = typeof pensionOffices.$inferSelect;
export type OfficeCaseContactRow = typeof officeCaseContacts.$inferSelect;
