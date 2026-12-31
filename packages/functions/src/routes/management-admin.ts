/**
 * Home → Management: the figures and the cases behind them
 * (services/management). Mounted at /api/admin/management; managers only,
 * read only.
 *
 *   GET /records/:metric  ?service &month &bucket &page
 *   GET /:section         ?service &month   month | open | payments | drv
 *
 * `service`: gpr (default) or company_pension; `month`: YYYY-MM, default
 * this month in Berlin.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { ManagementDashboard } from '../services/management';
import {
  MANAGEMENT_SERVICES,
  isSection,
  reportingMonth,
  sectionOf,
  type Metric,
} from '../services/management/rules';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('team.view'),
  requireCapability('finance.view')
);

const query = (today: string) =>
  z.object({
    service: z.enum(MANAGEMENT_SERVICES).default('gpr'),
    month: z
      .string()
      .default(today.slice(0, 7))
      .refine((m) => !!reportingMonth(m, today), 'Choose a month up to today'),
    bucket: z.enum(['m0', 'm1', 'm2', 'm3', 'm4', 'later']).optional(),
    page: z.coerce.number().int().min(1).default(1),
  });

async function answer(
  c: Context,
  run: (q: z.output<ReturnType<typeof query>>, now: Date) => Promise<object>
) {
  const now = new Date();
  const q = query(todayBerlin(now)).safeParse(c.req.query());
  if (!q.success)
    return c.json(
      { success: false, error: q.error.issues[0]?.message ?? 'Invalid query' },
      400
    );
  try {
    return c.json({ success: true, ...(await run(q.data, now)) });
  } catch (error) {
    logger.error('Management figures failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not load the figures' }, 500);
  }
}

const unknown = (c: Context) =>
  c.json({ success: false, error: 'Unknown figure' }, 404);

router.get('/records/:metric', (c) => {
  const metric = c.req.param('metric');
  return sectionOf(metric)
    ? answer(c, (q, now) =>
        ManagementDashboard.records(metric as Metric, q, now)
      )
    : unknown(c);
});

router.get('/:section', (c) => {
  const section = c.req.param('section');
  return isSection(section)
    ? answer(c, (q, now) => ManagementDashboard.section(section, q, now))
    : unknown(c);
});

export default router;
