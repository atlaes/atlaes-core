/**
 * An empty database next to the one the other tests use, for a test that
 * changes the schema or the list of applied migrations. Every test file runs
 * on the same database: what one leaves behind there reaches the next ones,
 * and the daily jobs do nothing while that list looks incomplete
 * (utils/database-version.ts).
 */
import { randomBytes } from 'crypto';
import { join } from 'path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { vi } from 'vitest';

export const MIGRATIONS = join(__dirname, '../drizzle/migrations');

export interface OwnDatabase {
  url: string;
  sql: ReturnType<typeof postgres>;
  drop(): Promise<void>;
}

export async function ownDatabase(
  prefix: string,
  baseUrl = process.env.DATABASE_URL!
): Promise<OwnDatabase> {
  const name = `${prefix}_${randomBytes(4).toString('hex')}`;
  const onBase = async (query: string) => {
    const base = postgres(baseUrl, { max: 1, onnotice: () => {} });
    await base.unsafe(query);
    await base.end();
  };
  await onBase(`create database ${name}`);
  const url = baseUrl.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  return {
    url,
    sql,
    async drop() {
      await sql.end();
      await onBase(`drop database if exists ${name} with (force)`);
    },
  };
}

/** On a connection of its own: drizzle changes how one writes dates. */
export async function migrateFrom(url: string, migrationsFolder = MIGRATIONS) {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  for (const schema of ['shared', 'gpr', 'claims', 'vbl'])
    await client.unsafe(`create schema if not exists ${schema}`);
  await migrate(drizzle(client), { migrationsFolder });
  await client.end();
}

/**
 * Modules imported from now on use this database. Returns the way back,
 * which also closes their connection.
 */
export function useDatabase(url: string): () => Promise<void> {
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  vi.resetModules();
  return async () => {
    const { closeDatabaseConnection } = await import('../utils/db');
    await closeDatabaseConnection();
    process.env.DATABASE_URL = before;
    vi.resetModules();
  };
}
