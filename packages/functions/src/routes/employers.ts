import { Hono } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { rateLimiter } from '../middleware/rate-limiter';
import { suggestEmployers } from '../services/employer-directory';

/**
 * Employer suggestions for the intake forms. Public: the CompanyPension
 * check asks before sign-up.
 *
 * POST /api/employers/search { query } → { employers: [{ id, name, city }] }
 *
 * POST on purpose: request URLs are logged with the caller's IP address,
 * and where somebody worked must not end up there.
 */
const searchSchema = z.object({ query: z.string().trim().max(255) });

const employersRoute = new Hono();

employersRoute.post(
  '/search',
  rateLimiter({ windowMs: 60 * 1000, max: 120 }),
  async (c) => {
    const parsed = searchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ success: false, error: 'Validation failed' }, 400);
    }
    try {
      const employers = await suggestEmployers(parsed.data.query);
      return c.json({ success: true, employers });
    } catch (error) {
      logger.error('Employer search failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Search failed' }, 500);
    }
  }
);

export default employersRoute;
