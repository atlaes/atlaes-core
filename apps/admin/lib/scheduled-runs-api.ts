import apiClient from './api';

/** Scheduled jobs (backend services/scheduled-runs.ts). Managers only. */
export interface ScheduledJob {
  job: string;
  label: string;
  /** Every day at this time, UTC, e.g. "06:30". */
  dailyAtUtc?: string;
  /** Or every hour at this minute. */
  hourlyAtMinute?: number;
  state:
    | 'ok'
    | 'problems'
    | 'running'
    | 'waiting'
    | 'off'
    | 'failed'
    | 'unfinished'
    | 'missing';
  warning: string | null;
  lastRun: {
    startedAt: string;
    finishedAt: string | null;
    result: Record<string, unknown> | null;
  } | null;
  lastSuccessAt: string | null;
}

export async function getScheduledJobs(): Promise<ScheduledJob[]> {
  const { data } = await apiClient.get('/admin/scheduled-runs');
  return data.jobs;
}
