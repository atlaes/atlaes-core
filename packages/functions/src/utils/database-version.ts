/**
 * Does the database have the migrations this version of the code was written
 * for? A deploy puts the new code live first and runs the migrations after
 * it, all in one transaction: until then, or when one of them fails, the new
 * code works on the old database.
 */
import { sql } from 'drizzle-orm';
import journal from '../drizzle/migrations/meta/_journal.json';
import { db } from './db';
import { logger, toErrorMeta } from './logger';

const TIMEOUT_MS = 5_000;
const entries: { tag: string; when: number }[] = journal.entries;

export interface DatabaseBehind {
  /** The last migration of this version. */
  expected: string;
  /** The last one the database has; null: none of this version. */
  applied: string | null;
}

/**
 * Null: up to date, newer (an older version runs again), or not known. A
 * database that does not answer is for the caller to notice.
 */
export async function databaseBehind(
  exec: Pick<typeof db, 'execute'> = db
): Promise<DatabaseBehind | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [row] = (await Promise.race([
      exec.execute(
        sql`select max(created_at)::text as last from drizzle.__drizzle_migrations`
      ),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('No answer')), TIMEOUT_MS);
      }),
    ])) as { last: string | null }[];
    if (!row?.last) return null;
    const last = Number(row.last);
    const expected = entries[entries.length - 1];
    if (last >= expected.when) return null;
    return {
      expected: expected.tag,
      applied: entries.filter((e) => e.when <= last).pop()?.tag ?? null,
    };
  } catch (error) {
    logger.warn('Migration state not known', toErrorMeta(error));
    return null;
  } finally {
    clearTimeout(timer);
  }
}
