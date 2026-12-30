/**
 * GPR work at the law firm (services/law-firm-monitor.ts). Mounted at
 * /api/admin/law-firm-monitor; managers only, read only.
 *
 *   GET /        the figures, or { overview: null } without a firm
 *   GET /:list   the records behind one figure
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import {
  LawFirmMonitorService,
  MONITOR_LISTS,
  type MonitorList,
} from '../services/law-firm-monitor';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('team.view')
);

router.get('/', async (c) => {
  try {
    return c.json({
      success: true,
      overview: await LawFirmMonitorService.overview(),
    });
  } catch (error) {
    logger.error('Law firm overview failed', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Could not load the law firm figures' },
      500
    );
  }
});

router.get('/:list', async (c) => {
  const list = c.req.param('list');
  if (!(MONITOR_LISTS as readonly string[]).includes(list))
    return c.json({ success: false, error: 'Unknown list' }, 404);
  try {
    return c.json({
      success: true,
      ...(await LawFirmMonitorService.records(list as MonitorList)),
    });
  } catch (error) {
    logger.error('Law firm records failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not load the list' }, 500);
  }
});

export default router;
