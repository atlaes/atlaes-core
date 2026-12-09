import type { Context, Next } from 'hono';
import { adminRoleUsable } from '../utils/admin-allowlist';

/**
 * Role gate for authenticated routes. Runs after `authMiddleware`, which
 * puts the decoded JWT user on the context; a route lists the roles it
 * accepts and anything else answers 403. Replaces the literal admin check
 * so law-firm and admin routes share one mechanism.
 *
 * On production the admin role only counts for the listed people
 * (utils/admin-allowlist), whatever the token or the database says.
 */
export const requireRole =
  (...roles: string[]) =>
  async (c: Context, next: Next) => {
    const user = c.get('user');
    if (
      !user ||
      !roles.includes(user.role) ||
      (user.role === 'admin' && !adminRoleUsable(user.email))
    ) {
      return c.json(
        { error: `Forbidden: ${roles.join(' or ')} access required` },
        403
      );
    }
    await next();
  };
