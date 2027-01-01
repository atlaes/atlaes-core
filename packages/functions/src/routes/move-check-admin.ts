/**
 * "After the update" (services/move-check). Mounted at
 * /api/admin/move-check; managers only.
 *
 *   GET  /        what was under way, per kind; changes nothing
 *   POST /tasks   { confirm: true }: staff tasks for that work
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { moveCheck, openOlderTasks } from '../services/move-check';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  // The counts cover the payout accounts and settings as well.
  requireCapability('settings.edit')
);

router.get('/', async (c) => {
  try {
    return c.json({ success: true, check: await moveCheck() });
  } catch (error) {
    logger.error('Move check failed', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Could not load the check after the update' },
      500
    );
  }
});

router.post(
  '/tasks',
  requireCapability('tasks.manage'),
  zValidator('json', z.object({ confirm: z.literal(true) })),
  async (c) => {
    try {
      const result = await openOlderTasks(c.get('user').id);
      return c.json({ success: true, ...result });
    } catch (error) {
      logger.error('Tasks after the update not opened', toErrorMeta(error));
      return c.json(
        {
          success: false,
          error: 'Not all tasks could be opened. You can start it again.',
        },
        500
      );
    }
  }
);

export default router;
