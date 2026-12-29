import type { Context, Next } from 'hono';
import type { LawFirmRight } from '../drizzle/schema/shared';

/**
 * Right gate for the law-firm portal, after `firmScope`, which reads the
 * membership from the database on every request: a right taken away stops
 * the next request of a session that is already open. The member role
 * (also `firm_admin`) and the ATLAES admin role confer nothing here.
 */
export const requireFirmRight =
  (right: LawFirmRight) => async (c: Context, next: Next) => {
    if (c.get('firm')?.membership.rights[right] !== true) {
      return c.json(
        {
          success: false,
          error: 'You do not have access to this area',
          code: 'firm_right_missing',
        },
        403
      );
    }
    await next();
  };
