/**
 * The scheduled jobs and when each has to have run. Pure. The times repeat
 * the `schedule` in resources/services/index.ts: change both.
 */

export const SCHEDULED_JOBS = {
  leads_reminders: {
    label: 'Reminders to people who asked for one',
    dailyAtUtc: '06:00',
  },
  client_updates: {
    label: 'Client updates, checks of claims and staff tasks',
    dailyAtUtc: '06:30',
  },
  payout_emails: {
    label: 'Payout e-mails and missing invoices',
    dailyAtUtc: '07:00',
  },
} as const satisfies Record<string, { label: string; dailyAtUtc: string }>;
export type ScheduledJob = keyof typeof SCHEDULED_JOBS;
export const SCHEDULED_JOB_KEYS = Object.keys(SCHEDULED_JOBS) as ScheduledJob[];

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A run may start late, and lasts five minutes at most. */
export const RUN_GRACE_MS = 30 * MINUTE;
/** Clocks may differ a little. */
const EARLY_MS = 5 * MINUTE;

export interface RunTimes {
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  error: string | null;
}

export type JobState =
  | 'ok'
  | 'running'
  /** Recording began after the last planned time. */
  | 'waiting'
  | 'failed'
  /** Started and never finished: it crashed or ran out of time. */
  | 'unfinished'
  /** No run since the last planned time. */
  | 'missing';

/** The last planned time that has to have led to a run by now. */
export function lastPlannedRun(job: ScheduledJob, now: Date): Date {
  const [h, m] = SCHEDULED_JOBS[job].dailyAtUtc.split(':').map(Number);
  const settled = new Date(now.getTime() - RUN_GRACE_MS);
  const planned = Date.UTC(
    settled.getUTCFullYear(),
    settled.getUTCMonth(),
    settled.getUTCDate(),
    h,
    m
  );
  return new Date(planned > settled.getTime() ? planned - DAY : planned);
}

export function jobState(
  job: ScheduledJob,
  last: RunTimes | null,
  /** When runs began to be recorded. */
  since: Date | null,
  now: Date
): { state: JobState; warning: string | null } {
  const planned = lastPlannedRun(job, now);
  const started = last?.startedAt.getTime() ?? -Infinity;
  if (started < planned.getTime() - EARLY_MS) {
    if (!since || since > planned)
      return last ? endOf(last, now) : { state: 'waiting', warning: null };
    return {
      state: 'missing',
      warning: last
        ? 'Did not run at the last planned time.'
        : 'Has never run since runs are recorded.',
    };
  }
  return endOf(last!, now);
}

function endOf(
  run: RunTimes,
  now: Date
): { state: JobState; warning: string | null } {
  if (run.status === 'ok') return { state: 'ok', warning: null };
  if (run.status === 'failed')
    return {
      state: 'failed',
      warning: `The last run failed${run.error ? `: ${run.error}` : '.'}`,
    };
  return now.getTime() - run.startedAt.getTime() > RUN_GRACE_MS
    ? {
        state: 'unfinished',
        warning: 'The last run started but did not finish.',
      }
    : { state: 'running', warning: null };
}
