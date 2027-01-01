/** A daily job does nothing while migrations of its version are missing. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import journal from '../drizzle/migrations/meta/_journal.json';
import { scheduledRuns } from '../drizzle/schema/scheduled-runs';
import { recordRun } from '../services/scheduled-runs';
import { databaseBehind } from './database-version';
import { db } from './db';

const last = journal.entries[journal.entries.length - 1];
const before = journal.entries[journal.entries.length - 2];

/** As if the last migration had not run yet. */
const without = (from: number) =>
  db.execute(
    sql`update drizzle.__drizzle_migrations set created_at = -created_at where created_at > ${from}`
  );

afterEach(async () => {
  await db.execute(
    sql`update drizzle.__drizzle_migrations set created_at = -created_at where created_at < 0`
  );
  await db.delete(scheduledRuns).where(eq(scheduledRuns.job, 'payout_emails'));
});

const job = () =>
  vi.fn(async () => ({ statusCode: 200, body: JSON.stringify({ emails: 0 }) }));

describe('a database behind the code', () => {
  it('an up-to-date or newer database: the job runs', async () => {
    expect(await databaseBehind()).toBeNull();
    const run = job();
    expect((await recordRun('payout_emails', run)).statusCode).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a missing migration: nothing runs, and managers see why', async () => {
    await without(before.when);
    expect(await databaseBehind()).toEqual({
      expected: last.tag,
      applied: before.tag,
    });
    const run = job();
    const res = await recordRun('payout_emails', run);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({ skipped: true });
    expect(run).not.toHaveBeenCalled();
    const [row] = await db
      .select()
      .from(scheduledRuns)
      .where(eq(scheduledRuns.job, 'payout_emails'));
    expect(row).toMatchObject({
      status: 'failed',
      error: `Not run: the database does not have migration ${last.tag} yet`,
    });
  });

  it('not known (no list of migrations, no answer): the job decides', async () => {
    const exec = { execute: () => Promise.reject(new Error('no table')) };
    expect(await databaseBehind(exec as any)).toBeNull();
  });
});
