/**
 * Records every run of a scheduled job and tells managers which one failed
 * or did not run (shared.scheduled_runs, migration 0073). In the platform
 * only, no e-mail.
 *
 * Recording never disturbs the job: a problem with it is logged, and it
 * gets a few seconds at most. The row is written before the job starts, so
 * a crash leaves it unfinished; if even that failed, the run is missing.
 */

import { randomUUID } from 'crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { noticesStartOn } from './privacy/deletion-settings';
import { OpsSettingsService } from './ops-settings';
import { db } from '../utils/db';
import { databaseBehind } from '../utils/database-version';
import { logger, toErrorMeta } from '../utils/logger';
import {
  scheduledRuns,
  type ScheduledRunRow,
} from '../drizzle/schema/scheduled-runs';
import {
  SCHEDULED_JOBS,
  SCHEDULED_JOB_KEYS,
  itemProblems,
  jobState,
  type JobState,
  type ScheduledJob,
} from '../utils/scheduled-jobs';

// A job added later has its own row, '_recording_began:<job>', written by its
// migration: no alarm before the first planned time after its deploy.
const RECORDING_BEGAN = '_recording_began';
const RECORD_TIMEOUT_MS = 5_000;

/** Short, one line, without e-mail addresses or query values. */
export function shortError(error: unknown): string {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const source = cause instanceof Error ? cause : error;
  const text = source instanceof Error ? source.message : String(source);
  return (
    text
      .split(/\r?\nparams:|\r?\n/)[0]
      .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+/g, '[e-mail]')
      .trim()
      .slice(0, 300) || 'Unknown error'
  );
}

/** Numbers, yes/no and nested groups of them; everything else is left out. */
export function countsOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, v]): [string, unknown][] => {
      if (v === null || typeof v === 'number' || typeof v === 'boolean')
        return [[key, v]];
      const nested = countsOf(v);
      return nested ? [[key, nested]] : [];
    })
  );
}

async function save(row: ScheduledRunRow): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { id: _, ...set } = row;
    await Promise.race([
      db
        .insert(scheduledRuns)
        .values(row)
        .onConflictDoUpdate({ target: scheduledRuns.id, set })
        .execute(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Recording took too long')),
          RECORD_TIMEOUT_MS
        );
      }),
    ]);
  } catch (error) {
    logger.error('Scheduled run not recorded', {
      job: row.job,
      status: row.status,
      ...toErrorMeta(error),
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Notes a part of the job that failed while the rest went on. */
export type NoteProblem = (what: string, error: unknown) => void;
/** Notes single cases that failed; the run itself counts as finished. */
export type NoteWarning = (text: string) => void;

/**
 * Runs a job's handler and records it. Not run, and recorded as failed:
 * migrations of this version are missing in the database, as between a
 * deploy and its migrations or after migrations that failed. The job would
 * work with half of what it needs. Failed: it threw, answered 500 or
 * noted a problem. Finished, but with items that failed: 'ok' with those in
 * `error`. The answer and the error are passed on unchanged.
 */
export async function recordRun<T extends { statusCode: number; body: string }>(
  job: ScheduledJob,
  handler: (problem: NoteProblem, warn: NoteWarning) => Promise<T>
): Promise<T> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const run: ScheduledRunRow = {
    id: randomUUID(),
    job,
    startedAt: new Date(),
    finishedAt: null,
    status: 'running',
    error: null,
    result: null,
  };
  const finish = (ok: boolean, result: Record<string, unknown> | null) => {
    const items = itemProblems(job, result);
    return save({
      ...run,
      finishedAt: new Date(),
      status: ok && !problems.length ? 'ok' : 'failed',
      error:
        [...problems, ...warnings, ...(items ? [items] : [])]
          .join('; ')
          .slice(0, 1000) || null,
      result,
    });
  };
  const behind = await databaseBehind();
  if (behind) {
    logger.error('Scheduled job not run: migrations are missing', {
      job,
      ...behind,
    });
    problems.push(
      `Not run: the database does not have migration ${behind.expected} yet`
    );
    await finish(false, null);
    return {
      statusCode: 503,
      body: JSON.stringify({ skipped: true, ...behind }),
    } as T;
  }
  await save(run);
  let response: T;
  try {
    response = await handler(
      (what, error) => problems.push(`${what}: ${shortError(error)}`),
      (text) => warnings.push(text)
    );
  } catch (error) {
    problems.push(shortError(error));
    await finish(false, null);
    throw error;
  }
  let result: Record<string, unknown> | null = null;
  try {
    result = countsOf(JSON.parse(response.body));
  } catch {
    // An answer without counts.
  }
  await finish(response.statusCode < 400, result);
  return response;
}

export interface JobView {
  job: ScheduledJob;
  label: string;
  /** Every day at this time, UTC; or every hour at this minute. */
  dailyAtUtc?: string;
  hourlyAtMinute?: number;
  state: JobState;
  /** What is wrong, in plain English; null when nothing is. */
  warning: string | null;
  lastRun: {
    startedAt: string;
    finishedAt: string | null;
    result: Record<string, unknown> | null;
  } | null;
  lastSuccessAt: string | null;
}

/** Jobs with a switch in the settings; the others are always on. */
const switchedOff = async (job: ScheduledJob): Promise<boolean> =>
  job === 'retention'
    ? !(await OpsSettingsService.retentionTrialRuns()).automatic &&
      !(await noticesStartOn())
    : job === 'application_reminders'
      ? !(await OpsSettingsService.applicationReminders()).startsOn
      : job === 'inactive_orders'
        ? !(await OpsSettingsService.inactiveOrders()).startsOn
        : job === 'document_reminders' &&
          Object.values(await OpsSettingsService.documentReminders()).every(
            (sequence) => !sequence.startsOn
          );

export async function scheduledJobs(
  now: Date = new Date()
): Promise<JobView[]> {
  const latest = async (
    job: string,
    success = false
  ): Promise<ScheduledRunRow | null> => {
    const [row] = await db
      .select()
      .from(scheduledRuns)
      .where(
        and(
          eq(scheduledRuns.job, job),
          success ? eq(scheduledRuns.status, 'ok') : undefined,
          success ? isNull(scheduledRuns.error) : undefined
        )
      )
      .orderBy(desc(scheduledRuns.startedAt))
      .limit(1);
    return row ?? null;
  };
  const since = (await latest(RECORDING_BEGAN))?.startedAt ?? null;
  return Promise.all(
    SCHEDULED_JOB_KEYS.map(async (job) => {
      const [last, success, own, off] = await Promise.all([
        latest(job),
        latest(job, true),
        latest(`${RECORDING_BEGAN}:${job}`),
        switchedOff(job),
      ]);
      return {
        job,
        ...SCHEDULED_JOBS[job],
        ...(off
          ? { state: 'off' as const, warning: null }
          : jobState(job, last, own?.startedAt ?? since, now)),
        lastRun: last && {
          startedAt: last.startedAt.toISOString(),
          finishedAt: last.finishedAt?.toISOString() ?? null,
          result: last.result,
        },
        lastSuccessAt: success?.startedAt.toISOString() ?? null,
      };
    })
  );
}
