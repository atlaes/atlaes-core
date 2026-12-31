/**
 * GPR work at the law firm (services/law-firm-monitor.ts). Mounted at
 * /api/admin/law-firm-monitor; managers only, read only.
 * ?month=YYYY-MM (default: this month) counts for `released` and `submitted`.
 * ?posted=any: a posting recorded by staff counts too, as on the management
 * dashboard; without it only what the firm reported.
 *
 *   GET /        the figures, or { overview: null } without a firm
 *   GET /:list   the records behind one figure
 */

import { Hono, type Context } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import {
  LawFirmMonitorService,
  MONITOR_LISTS,
  type MonitorList,
} from '../services/law-firm-monitor';
import { reportingMonth } from '../services/management/rules';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('team.view')
);

/** Anything but a month up to this one: this month. */
const month = (c: Context) =>
  reportingMonth(c.req.query('month'), todayBerlin()) ?? undefined;

const anyRecord = (c: Context) => c.req.query('posted') === 'any';

router.get('/', async (c) => {
  try {
    return c.json({
      success: true,
      overview: await LawFirmMonitorService.overview(
        new Date(),
        month(c),
        anyRecord(c)
      ),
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
      ...(await LawFirmMonitorService.records(
        list as MonitorList,
        new Date(),
        month(c),
        anyRecord(c)
      )),
    });
  } catch (error) {
    logger.error('Law firm records failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not load the list' }, 500);
  }
});

export default router;
