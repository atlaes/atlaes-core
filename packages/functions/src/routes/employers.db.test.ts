import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { employers } from '../drizzle/schema/shared';
import { clearEmployerCache } from '../services/employer-directory';
import employersRoute from './employers';

const app = new Hono().route('/api/employers', employersRoute);
const search = (body: unknown) =>
  app.request('/api/employers/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const names = async (query: string) =>
  ((await (await search({ query })).json()) as any).employers.map(
    (e: { name: string }) => e.name
  );

const restore = () =>
  db
    .update(employers)
    .set({ isActive: true })
    .where(eq(employers.name, 'adidas AG'));

describe('POST /api/employers/search', () => {
  beforeEach(clearEmployerCache);
  afterAll(async () => {
    await restore();
    clearEmployerCache();
  });

  it('has the whole seed list', async () => {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(employers);
    expect(count).toBeGreaterThanOrEqual(881);
  });

  it('suggests seeded employers, also by another name', async () => {
    expect(await names('adidas')).toContain('adidas AG');
    expect(await names('DESY')).toContain(
      'Deutsches Elektronen-Synchrotron (DESY)'
    );
  });

  it('leaves out hidden employers', async () => {
    await db
      .update(employers)
      .set({ isActive: false })
      .where(eq(employers.name, 'adidas AG'));
    expect(await names('adidas')).not.toContain('adidas AG');
    await restore();
  });

  it('rejects a broken request', async () => {
    expect((await search('not json')).status).toBe(400);
    expect((await search({ query: 'x'.repeat(256) })).status).toBe(400);
    expect((await search({ query: ['a'] })).status).toBe(400);
  });
});
