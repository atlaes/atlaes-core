import {
  index,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { shared } from './shared';

/**
 * One row per run of a scheduled job (migration 0073), written by
 * services/scheduled-runs.ts. A row that stays 'running' is a run that
 * crashed. The row '_recording_began' marks when recording started.
 */
export const scheduledRuns = shared.table(
  'scheduled_runs',
  {
    id: uuid('id').primaryKey(),
    job: varchar('job', { length: 60 }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: varchar('status', { length: 10 }).notNull(), // running | ok | failed
    // Short and without personal data. With 'ok': the items that failed.
    error: text('error'),
    // Counts only.
    result: jsonb('result').$type<Record<string, unknown>>(),
  },
  (t) => ({
    jobIdx: index('scheduled_runs_job_idx').on(t.job, t.startedAt),
  })
);

export type ScheduledRunRow = typeof scheduledRuns.$inferSelect;
