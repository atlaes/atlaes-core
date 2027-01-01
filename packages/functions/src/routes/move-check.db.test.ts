/** Who may open "After the update", and that it needs a confirmation. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, users } from '../drizzle/schema/shared';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffRoles } from '../drizzle/schema/staff-roles';
import moveCheckAdmin from './move-check-admin';

const app = new Hono();
app.route('/api/admin/move-check', moveCheckAdmin);
const ids: string[] = [];
const tokens: Record<string, string> = {};

async function person(name: string, role: string, staffRole?: string) {
  const email = `move-${name}-${randomUUID()}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, role, emailVerified: true })
    .returning();
  ids.push(u.id);
  if (staffRole)
    await db
      .insert(staffRoles)
      .values({ userId: u.id, role: staffRole as any });
  tokens[name] = AuthService.generateTokens({
    userId: u.id,
    email,
    emailVerified: true,
    role,
  } as any).accessToken;
}

const call = (who: string | null, path = '', body?: unknown) =>
  app.request(`/api/admin/move-check${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}),
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  await person('manager', 'admin', 'manager');
  await person('caseManager', 'admin', 'case_manager');
  await person('caller', 'admin', 'caller');
  await person('firm', 'law_firm');
  await person('client', 'user');
});
afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'older_payout_mails'));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
});

describe('/api/admin/move-check', () => {
  it('only for managers', async () => {
    expect((await call(null)).status).toBe(401);
    for (const who of ['caseManager', 'caller', 'firm', 'client']) {
      expect([who, (await call(who)).status]).toEqual([who, 403]);
      expect([
        who,
        (await call(who, '/tasks', { confirm: true })).status,
      ]).toEqual([who, 403]);
    }
  });

  it('a manager reads it', async () => {
    const res = await call('manager');
    expect(res.status).toBe(200);
    const { check } = (await res.json()) as any;
    expect(check.lines.length).toBeGreaterThan(15);
    expect(check.updatedAt).toEqual(expect.any(String));
  });

  it('opens tasks only with the confirmation', async () => {
    for (const body of [{}, { confirm: false }, { confirm: 'yes' }])
      expect((await call('manager', '/tasks', body)).status).toBe(400);
  });

  it('the payout e-mails go only with the list the manager saw', async () => {
    const { mails } = ((await (await call('manager')).json()) as any).check;
    expect(mails.sending).toBe(false);
    for (const body of [{}, { send: 'yes' }, { send: true }])
      expect((await call('manager', '/mails', body)).status).toBe(400);
    for (const who of ['caseManager', 'caller', 'firm', 'client'])
      expect([
        who,
        (await call(who, '/mails', { send: true, seen: mails.seen })).status,
      ]).toEqual([who, 403]);
    const old = await call('manager', '/mails', { send: true, seen: 'older' });
    expect(old.status).toBe(409);
    const sending = async () =>
      ((await (await call('manager')).json()) as any).check.mails.sending;
    expect(await sending()).toBe(false);
    const go = { send: true, seen: mails.seen };
    expect((await call('manager', '/mails', go)).status).toBe(200);
    expect(await sending()).toBe(true);
    expect((await call('manager', '/mails', { send: false })).status).toBe(200);
    expect(await sending()).toBe(false);
  });
});
