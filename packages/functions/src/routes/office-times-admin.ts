/**
 * Pension office times and complaints (services/office-times). Mounted at
 * /api/admin/office-times; managers only, read only.
 *
 *   GET /?from=YYYY-MM&to=YYYY-MM        the figures, by month of posting
 *   GET /claims?measure=&list=&office=   the claims behind one figure
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { knownList, OfficeTimesService } from '../services/office-times';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('team.view')
);

const month = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/)
  .optional()
  .transform((v) => v ?? null);
const period = z.object({ from: month, to: month });
const listQuery = period
  .extend({
    measure: z.enum(['handling', 'complaints', 'gaps']),
    list: z.string().max(40),
    office: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .transform((v) => v ?? null),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((q) => knownList(q.measure, q.list));

const refused = (c: Context) =>
  c.json({ success: false, error: 'Unknown period or list' }, 400);
const failed = (c: Context, error: unknown) => {
  logger.error('Pension office figures failed', toErrorMeta(error));
  return c.json(
    { success: false, error: 'Could not load the pension office figures' },
    500
  );
};

router.get('/', async (c) => {
  const q = period.safeParse(c.req.query());
  if (!q.success) return refused(c);
  try {
    return c.json({
      success: true,
      figures: await OfficeTimesService.overview(q.data),
    });
  } catch (error) {
    return failed(c, error);
  }
});

router.get('/claims', async (c) => {
  const q = listQuery.safeParse(c.req.query());
  if (!q.success) return refused(c);
  const { from, to, ...request } = q.data;
  try {
    return c.json({
      success: true,
      ...(await OfficeTimesService.list({ from, to }, request)),
    });
  } catch (error) {
    return failed(c, error);
  }
});

export default router;
