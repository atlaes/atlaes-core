import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { requireRole } from './roles';
import type { AuthUser } from './auth';
import { StaffRolesService } from '../services/staff-roles';

function appWithUser(user: AuthUser | null, ...roles: string[]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (user) c.set('user', user);
    await next();
  });
  app.get('/x', requireRole(...roles), (c) => c.json({ ok: true }));
  return app;
}

const asRole = (role: string): AuthUser => ({
  id: 'u1',
  email: 'x@example.com',
  emailVerified: true,
  role,
});

describe('requireRole', () => {
  // The staff roles themselves: routes/staff-roles.db.test.ts.
  let roleOf: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    roleOf = vi.spyOn(StaffRolesService, 'roleOf').mockResolvedValue('manager');
  });
  afterEach(() => roleOf.mockRestore());

  it('passes a listed role', async () => {
    const res = await appWithUser(asRole('law_firm'), 'law_firm').request('/x');
    expect(res.status).toBe(200);
  });

  it('accepts any of several roles', async () => {
    const res = await appWithUser(asRole('admin'), 'law_firm', 'admin').request(
      '/x'
    );
    expect(res.status).toBe(200);
  });

  it('rejects an unlisted role with 403', async () => {
    const res = await appWithUser(asRole('user'), 'admin').request('/x');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'Forbidden: admin access required',
    });
  });

  it('rejects a missing user', async () => {
    const res = await appWithUser(null, 'admin').request('/x');
    expect(res.status).toBe(403);
  });

  it('does not let a law-firm user through an admin gate', async () => {
    const res = await appWithUser(asRole('law_firm'), 'admin').request('/x');
    expect(res.status).toBe(403);
  });

  describe('on production', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('refuses an admin token for an address not on the list', async () => {
      vi.stubEnv('APP_STAGE', 'production');
      const res = await appWithUser(asRole('admin'), 'admin').request('/x');
      expect(res.status).toBe(403);
    });

    it('passes an admin token for a listed address', async () => {
      vi.stubEnv('APP_STAGE', 'production');
      const res = await appWithUser(
        { ...asRole('admin'), email: 'Johannes@atlaes.de' },
        'law_firm',
        'admin'
      ).request('/x');
      expect(res.status).toBe(200);
    });

    it('leaves law-firm members alone', async () => {
      vi.stubEnv('APP_STAGE', 'production');
      const res = await appWithUser(asRole('law_firm'), 'law_firm').request(
        '/x'
      );
      expect(res.status).toBe(200);
    });
  });
});
