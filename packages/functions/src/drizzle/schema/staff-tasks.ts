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
import { shared, users } from './shared';
import { claimsTable } from './claims';

/**
 * One record per piece of staff work (migration 0068, handover v1.2 ch. 02
 * and 04). A claim can have any number of open tasks, also of the same
 * type. Written through services/staff-tasks only, which also keeps the
 * history. Task types: utils/staff-tasks.ts.
 */
export const staffTasks = shared.table(
  'staff_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Null while there is no claim: an unmatched letter, a free review.
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    type: varchar('type', { length: 40 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    detail: text('detail'),
    status: varchar('status', { length: 10 }).notNull().default('open'), // open | done | cancelled
    priority: varchar('priority', { length: 10 }).notNull().default('normal'), // normal | urgent
    // Who does it; null = unassigned. Not the claim's communication owner.
    ownerId: uuid('owner_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // The internal date staff work to (Berlin calendar date).
    dueDate: date('due_date').notNull(),
    // An outside deadline, if any. Never moved with the due date.
    hardDeadline: date('hard_deadline'),
    // When the underlying letter, upload or request arrived (age, targets).
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Payout alerts: escalation and urgency of the alert when last looked
    // at, so that only a change for the worse raises the task again.
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    sourceUrgent: boolean('source_urgent').notNull().default(false),
    // When a manager was alerted that this task is overdue (once per
    // clock). Never written by a source; cleared when the task reopens.
    overdueAlertedAt: timestamp('overdue_alerted_at', { withTimezone: true }),
    // What it is about: 'claim_review' | 'drv_letter' | 'lead' |
    // 'payout_task' | 'possible_duplicate' | 'internal_review' |
    // 'office_action' and the id there. Null for tasks a person created.
    sourceType: varchar('source_type', { length: 30 }),
    sourceId: varchar('source_id', { length: 100 }),
    // One automatic task per cause, ever; null for manual tasks.
    dedupeKey: varchar('dedupe_key', { length: 200 }),
    // The person, or the rule for an automatic task.
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByRule: varchar('created_by_rule', { length: 60 }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    closeReason: text('close_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    dedupeUq: uniqueIndex('staff_tasks_dedupe_key_uq').on(t.dedupeKey),
    claimIdx: index('staff_tasks_claim_idx').on(t.claimId),
    ownerIdx: index('staff_tasks_owner_idx').on(t.status, t.ownerId, t.dueDate),
    sourceIdx: index('staff_tasks_source_idx').on(t.sourceType, t.sourceId),
  })
);

/** Append-only history of a task. */
export const staffTaskEvents = shared.table(
  'staff_task_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => staffTasks.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 30 }).notNull(), // StaffTaskAction
    // Null: the system.
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Owner ids, dates, priorities, statuses or claim ids, per action.
    fromValue: text('from_value'),
    toValue: text('to_value'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    taskIdx: index('staff_task_events_task_idx').on(t.taskId, t.createdAt),
  })
);

export type StaffTaskRow = typeof staffTasks.$inferSelect;
export type StaffTaskEventRow = typeof staffTaskEvents.$inferSelect;
