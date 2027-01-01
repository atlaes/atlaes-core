/** A daily job does nothing while migrations of its version are missing. */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import journal from '../drizzle/migrations/meta/_journal.json';
import {
  migrateFrom,
  ownDatabase,
  useDatabase,
  type OwnDatabase,
} from '../test/own-database';

const last = journal.entries[journal.entries.length - 1];
const before = journal.entries[journal.entries.length - 2];

// Never on the database the other tests use: their daily jobs would stop.
let own: OwnDatabase;
let back: () => Promise<void>;
let databaseBehind: typeof import('./database-version').databaseBehind;
let recordRun: typeof import('../services/scheduled-runs').recordRun;

beforeAll(async () => {
  own = await ownDatabase('behind');
  await migrateFrom(own.url);
  back = useDatabase(own.url);
  ({ databaseBehind } = await import('./database-version'));
  ({ recordRun } = await import('../services/scheduled-runs'));
}, 60_000);

afterAll(async () => {
  await back?.();
  await own?.drop();
});

/** As if the last migration had not run yet. */
const without = (from: number) =>
  own.sql`update drizzle.__drizzle_migrations
    set created_at = -created_at where created_at > ${from}`;

afterEach(async () => {
  await own.sql`update drizzle.__drizzle_migrations
    set created_at = -created_at where created_at < 0`;
  await own.sql`delete from shared.scheduled_runs where job = 'payout_emails'`;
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
    const [row] = await own.sql`select status, error from shared.scheduled_runs
      where job = 'payout_emails'`;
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
