import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { validateUuidParams } from '../middleware/validate-uuid';
import { claimPrefill } from '../services/claim-prefill';
import { logger, toErrorMeta } from '../utils/logger';

const claimPrefillRoutes = new Hono();

/** GET /api/claims/:id/prefill — suggestions from the eligibility check. */
claimPrefillRoutes.get(
  '/:id/prefill',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const prefill = await claimPrefill(
        c.req.param('id') as string,
        c.get('user').id
      );
      if (!prefill)
        return c.json({ success: false, error: 'Claim not found' }, 404);
      return c.json({ success: true, prefill });
    } catch (error) {
      logger.error('Claim prefill failed', toErrorMeta(error));
      return c.json(
        { success: false, error: 'Failed to load the suggestions' },
        500
      );
    }
  }
);

export default claimPrefillRoutes;
