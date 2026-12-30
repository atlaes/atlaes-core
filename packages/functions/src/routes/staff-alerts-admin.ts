/**
 * Overdue staff tasks shown to a manager. Mounted at
 * /api/admin/staff-alerts; managers only.
 *
 *   GET /         the alerts for the signed-in manager, still open and
 *                 overdue, longest first: { tasks, total } as on
 *                 /api/admin/staff-tasks; limit, offset
 *   GET /preview  { wouldAlert }: how many tasks the next daily check
 *                 would alert about if it ran now
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { StaffTasksService } from '../services/staff-tasks';
import { overdueToAlert, teamAlertsFor } from '../services/staff-tasks/overdue';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('tasks.manage')
);

const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

router.get('/', async (c) => {
  const page = pageSchema.safeParse(c.req.query());
  if (!page.success)
    return c.json({ success: false, error: 'Validation failed' }, 400);
  try {
    const { id } = c.get('user');
    const result = await StaffTasksService.list(
      { ...page.data, where: await teamAlertsFor(id) },
      { id, role: await staffRoleOf(c) }
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    logger.error('Team alerts failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not load the alerts' }, 500);
  }
});

router.get('/preview', async (c) => {
  try {
    return c.json({ success: true, wouldAlert: await overdueToAlert() });
  } catch (error) {
    logger.error('Overdue alert preview failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not count the tasks' }, 500);
  }
});

export default router;
