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
  retention: {
    label:
      'Retention trial runs and notices to inactive accounts (nothing is deleted)',
    dailyAtUtc: '05:30',
  },
  letter_reading: {
    label: 'DRV letters whose reading or translation got stuck',
    dailyAtUtc: '05:45',
  },
  application_reminders: {
    label: 'Reminders for unfinished applications (GPR)',
    hourlyAtMinute: 15,
  },
  document_reminders: {
    label: 'Reminders for missing documents and their follow-up (GPR)',
    dailyAtUtc: '07:30',
  },
  inactive_orders: {
    label: 'Orders without an answer for a long time (GPR)',
    dailyAtUtc: '07:45',
  },
} as const satisfies Record<
  string,
  { label: string } & ({ dailyAtUtc: string } | { hourlyAtMinute: number })
>;
export type ScheduledJob = keyof typeof SCHEDULED_JOBS;
export const SCHEDULED_JOB_KEYS = Object.keys(SCHEDULED_JOBS) as ScheduledJob[];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A run may start late, and lasts five minutes at most. */
export const RUN_GRACE_MS = 30 * MINUTE;
/** Clocks may differ a little. */
const EARLY_MS = 5 * MINUTE;

/**
 * What a finished run could not do, from the counts it returned: single
 * e-mails or cases that failed do not fail the run itself.
 */
export function itemProblems(
  job: ScheduledJob,
  result: Record<string, unknown> | null
): string | null {
  const count = (value: unknown) => (typeof value === 'number' ? value : 0);
  if (
    job === 'leads_reminders' ||
    job === 'application_reminders' ||
    job === 'document_reminders'
  ) {
    const failed = count(result?.failed);
    const due = count(result?.due) || count(result?.sent) + failed;
    return failed ? `${failed} of ${due} due reminders were not sent` : null;
  }
  if (job === 'retention') {
    const failed = count(result?.noticesFailed);
    return failed ? `${failed} deletion notices were not sent` : null;
  }
  if (job === 'letter_reading') {
    const failed = count(result?.failed);
    return failed ? `${failed} letters could not be taken up` : null;
  }
  if (job === 'payout_emails') {
    const invoices = result?.invoices as Record<string, unknown> | null;
    const missing = count(invoices?.missing);
    return missing
      ? `${missing} of ${count(invoices?.found) || missing} missing invoices still missing`
      : null;
  }
  return null;
}

export interface RunTimes {
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  /** With status 'ok': what the run could not do (itemProblems). */
  error: string | null;
}

export type JobState =
  | 'ok'
  /** Finished, but some items failed. */
  | 'problems'
  | 'running'
  /** Recording began after the last planned time. */
  | 'waiting'
  /** Turned off in the settings: the run does nothing. */
  | 'off'
  | 'failed'
  /** Started and never finished: it crashed or ran out of time. */
  | 'unfinished'
  /** No run since the last planned time. */
  | 'missing';

/** The last planned time that has to have led to a run by now. */
export function lastPlannedRun(job: ScheduledJob, now: Date): Date {
  const times = SCHEDULED_JOBS[job];
  const settled = new Date(now.getTime() - RUN_GRACE_MS);
  if ('hourlyAtMinute' in times) {
    const hour = Math.floor(settled.getTime() / HOUR) * HOUR;
    const planned = hour + times.hourlyAtMinute * MINUTE;
    return new Date(planned > settled.getTime() ? planned - HOUR : planned);
  }
  const [h, m] = times.dailyAtUtc.split(':').map(Number);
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
  /** When runs of this job began to be recorded. */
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
  if (run.status === 'ok')
    return run.error
      ? {
          state: 'problems',
          warning: `The last run finished with problems: ${run.error}.`,
        }
      : { state: 'ok', warning: null };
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
