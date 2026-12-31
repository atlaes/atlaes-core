/**
 * Figures for management (launch handover ch. 12), German pension refunds
 * only. Mounted at /api/admin/management-figures; managers only.
 *
 *   GET /refunds       refunds that arrived, by value date
 *   GET /refunds/list  the credits behind them (`list=counted|corrected`)
 *   GET /leads         new leads per week, month and quarter, and by source
 *   GET /leads/list    the leads behind them (`source`, `detail`,
 *                      `affiliates`, `eligibility`)
 *
 * All take `period=week|month|quarter` and `day=YYYY-MM-DD`, any day of the
 * period; without them this month. Lists take `page`.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import {
  ELIGIBILITIES,
  affiliateTotals,
  leadPage,
  leadTotal,
  sourceGroups,
} from '../services/management-figures/lead-rules';
import { loadLeads } from '../services/management-figures/leads';
import {
  PERIOD_KINDS,
  resolvePeriod,
} from '../services/management-figures/periods';
import {
  REFUND_LISTS,
  creditsOf,
  loadCredits,
  refundFigures,
} from '../services/management-figures/refunds';
import { isIsoDate, todayBerlin } from '../services/payout-flow/deadlines';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('finance.view')
);

const page = z.coerce.number().int().min(1).max(1_000_000).default(1);
const periodQuery = z.object({
  period: z.enum(PERIOD_KINDS).default('month'),
  day: z
    .string()
    .refine((v) => isIsoDate(v) && v >= '2000-01-01', 'Enter a date')
    .refine((v) => v <= todayBerlin(), 'This period has not started yet')
    .optional(),
});
const refundListQuery = periodQuery.extend({
  list: z.enum(REFUND_LISTS).default('counted'),
  page,
});
const leadListQuery = periodQuery.extend({
  source: z.string().max(2200).optional(),
  detail: z.string().max(1000).optional(),
  affiliates: z.enum(['true']).optional(),
  eligibility: z.enum(ELIGIBILITIES).optional(),
  page,
});

/** Reads the query, answers and turns a failure into one sentence. */
function figures<T extends z.ZodTypeAny>(
  schema: T,
  what: string,
  read: (query: z.output<T>, now: Date) => Promise<object>
) {
  return async (c: Context) => {
    const query = schema.safeParse(c.req.query());
    if (!query.success)
      return c.json(
        { success: false, error: query.error.issues[0].message },
        400
      );
    const now = new Date();
    try {
      return c.json({
        success: true,
        service: 'drv_refund',
        observedAt: now.toISOString(),
        ...(await read(query.data, now)),
      });
    } catch (error) {
      logger.error(`Management figures failed: ${what}`, toErrorMeta(error));
      return c.json({ success: false, error: `Could not load ${what}` }, 500);
    }
  };
}

const periodOf = (q: z.output<typeof periodQuery>, now: Date) =>
  resolvePeriod(q.period, q.day ?? todayBerlin(now), now);

router.get(
  '/refunds',
  figures(periodQuery, 'the refund figures', async (q, now) => ({
    figures: refundFigures(await loadCredits(), periodOf(q, now)),
  }))
);

router.get(
  '/refunds/list',
  figures(refundListQuery, 'the credits', async (q, now) => {
    const period = periodOf(q, now);
    return {
      period,
      ...creditsOf(await loadCredits(), period, q.list, q.page),
    };
  })
);

router.get(
  '/leads',
  figures(periodQuery, 'the lead figures', async (q, now) => {
    const leads = await loadLeads();
    const day = q.day ?? todayBerlin(now);
    const [week, month, quarter] = PERIOD_KINDS.map((kind) =>
      leadTotal(leads, resolvePeriod(kind, day, now))
    );
    const period = periodOf(q, now);
    const sources = sourceGroups(leads, period);
    return {
      totals: { week, month, quarter },
      period,
      sources,
      affiliates: affiliateTotals(sources),
      recordedSince: leads.length ? leads[leads.length - 1].at : null,
    };
  })
);

router.get(
  '/leads/list',
  figures(leadListQuery, 'the leads', async (q, now) => {
    const period = periodOf(q, now);
    return {
      period,
      ...leadPage(
        await loadLeads(),
        period,
        { ...q, affiliates: q.affiliates === 'true' },
        q.page
      ),
    };
  })
);

export default router;
