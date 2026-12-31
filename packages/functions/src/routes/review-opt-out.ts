/**
 * POST /api/review-opt-out { token }: the client followed "Don't ask me for a
 * review" in the review e-mail and confirmed it on the page. No login; the
 * signed link can do nothing else, and nothing about the client is returned.
 * The link in an optional e-mail comes here too, for all of those.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { rateLimiter } from '../middleware/rate-limiter';
import { optOutByLink } from '../services/contact-history/permission';
import { ReviewInvitationService } from '../services/payout-emails/review-invitation';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();

router.post(
  '/',
  rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Too many attempts. Please try again in 15 minutes.',
  }),
  async (c) => {
    const parsed = z
      .object({ token: z.string().max(200) })
      .safeParse(await c.req.json().catch(() => ({})));
    try {
      if (
        !parsed.success ||
        !(
          (await optOutByLink(parsed.data.token)) ||
          (await ReviewInvitationService.optOutByLink(parsed.data.token))
        )
      )
        return c.json(
          { success: false, error: 'This link is not valid', code: 'link' },
          400
        );
      return c.json({ success: true });
    } catch (error) {
      logger.error('Review opt-out failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Could not save this' }, 500);
    }
  }
);

export default router;
