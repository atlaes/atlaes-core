/** The record of the scheduled runs (migration 0073) against PostgreSQL. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { users } from '../drizzle/schema/shared';
import { scheduledRuns } from '../drizzle/schema/scheduled-runs';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { recordRun, scheduledJobs } from '../services/scheduled-runs';
import scheduledRunsAdmin from './scheduled-runs-admin';

const JOB = 'leads_reminders';
const app = new Hono();
app.route('/api/admin/scheduled-runs', scheduledRunsAdmin);
const userIds: string[] = [];

const clear = () => db.delete(scheduledRuns).where(eq(scheduledRuns.job, JOB));
const jobNow = async (now?: Date) =>
  (await scheduledJobs(now)).find((j) => j.job === JOB)!;
const answer = (statusCode: number, body: object) => async () => ({
  statusCode,
  body: JSON.stringify(body),
});

beforeAll(async () => {
  // Also without the marker, should another test have emptied the table.
  const file = await readFile(
    fileURLToPath(
      new URL(
        '../drizzle/migrations/0073_staff_cover_and_runs.sql',
        import.meta.url
      )
    ),
    'utf8'
  );
  for (const part of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(part));
});
beforeEach(clear);
afterAll(async () => {
  await clear();
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
});

describe('scheduled runs', () => {
  it('the migration ran twice and marked the beginning once', async () => {
    const began = await db
      .select()
      .from(scheduledRuns)
      .where(eq(scheduledRuns.job, '_recording_began'));
    expect(began).toHaveLength(1);
  });

  it('records a good run, with its counts only', async () => {
    const body = { sent: 2, mail: 'a@example.com', part: { n: 1, list: [1] } };
    const res = await recordRun(JOB, answer(200, body));
    expect(JSON.parse(res.body)).toEqual(body);
    const job = await jobNow();
    expect(job).toMatchObject({ state: 'ok', warning: null });
    expect(job.lastRun!.result).toEqual({ sent: 2, part: { n: 1 } });
    expect(job.lastSuccessAt).toBe(job.lastRun!.startedAt);
  });

  it('failed items: finished with problems, not a success', async () => {
    const body = { ok: true, due: 12, sent: 0, failed: 12 };
    const res = await recordRun(JOB, answer(200, body));
    expect(res).toEqual({ statusCode: 200, body: JSON.stringify(body) });
    expect(await jobNow()).toMatchObject({
      state: 'problems',
      warning:
        'The last run finished with problems: 12 of 12 due reminders were not sent.',
      lastSuccessAt: null,
    });
  });

  it('records a failed one: 500, a failed part, or an exception', async () => {
    await recordRun(JOB, answer(200, {}));
    const good = (await jobNow()).lastSuccessAt;
    expect(good).not.toBeNull();
    await recordRun(JOB, answer(500, {}));
    expect((await jobNow()).state).toBe('failed');
    await recordRun(JOB, async (problem) => {
      problem('Check', new Error('no such mailbox: jo@example.com'));
      return { statusCode: 200, body: '{}' };
    });
    expect(await jobNow()).toMatchObject({
      state: 'failed',
      warning: 'The last run failed: Check: no such mailbox: [e-mail]',
      lastSuccessAt: good,
    });
    const crash = recordRun(JOB, async () => {
      throw new Error('boom');
    });
    await expect(crash).rejects.toThrow('boom');
    expect((await jobNow()).warning).toBe('The last run failed: boom');
  });

  it('a crash stays unfinished, and no run at all is missing', async () => {
    const day = (n: number, time: string) =>
      new Date(`${addDaysIso(todayBerlin(), n)}T${time}:00Z`);
    await db.insert(scheduledRuns).values({
      id: randomUUID(),
      job: JOB,
      startedAt: day(3, '06:00'),
      status: 'running',
    });
    expect((await jobNow(day(3, '07:00'))).state).toBe('unfinished');
    expect((await jobNow(day(4, '07:00'))).state).toBe('missing');
    await clear();
    expect(await jobNow(day(4, '07:00'))).toMatchObject({
      state: 'missing',
      warning: 'Has never run since runs are recorded.',
      lastRun: null,
      lastSuccessAt: null,
    });
  });

  it('a recording that fails does not touch the job', async () => {
    const rename = (from: string, to: string) =>
      db.execute(sql.raw(`alter table shared.${from} rename to ${to}`));
    await rename('scheduled_runs', 'scheduled_runs_gone');
    try {
      const res = await recordRun(JOB, answer(200, { sent: 1 }));
      expect(res.body).toBe('{"sent":1}');
    } finally {
      await rename('scheduled_runs_gone', 'scheduled_runs');
    }
    expect((await jobNow()).lastRun).toBeNull();
  });

  it('is for managers', async () => {
    const statusFor = async (role: 'manager' | 'case_manager' | 'caller') => {
      const [u] = await db
        .insert(users)
        .values({
          email: `runs-${randomUUID()}@example.com`,
          emailVerified: true,
          role: 'admin',
        })
        .returning();
      userIds.push(u.id);
      await db.insert(staffRoles).values({ userId: u.id, role });
      const { accessToken } = AuthService.generateTokens({
        userId: u.id,
        email: u.email,
        emailVerified: true,
        role: 'admin',
      });
      const res = await app.request('/api/admin/scheduled-runs', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return res.status;
    };
    expect(await statusFor('manager')).toBe(200);
    expect(await statusFor('case_manager')).toBe(403);
    expect(await statusFor('caller')).toBe(403);
  });
});
