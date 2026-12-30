/**
 * Scheduled jobs with their last run. Mounted at
 * /api/admin/scheduled-runs; managers only.
 *
 *   GET /   { jobs }, each with its state and, if something is wrong, a
 *           warning (services/scheduled-runs.ts)
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { scheduledJobs } from '../services/scheduled-runs';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('settings.edit')
);

router.get('/', async (c) => {
  try {
    return c.json({ success: true, jobs: await scheduledJobs() });
  } catch (error) {
    logger.error('Scheduled jobs failed to load', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Could not load the scheduled jobs' },
      500
    );
  }
});

export default router;
