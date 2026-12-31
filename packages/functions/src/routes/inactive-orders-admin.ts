/**
 * Orders the client left unanswered (services/inactive-orders). Mounted at
 * /api/admin/inactive-orders; managers only. A decision is a record: no
 * claim changes and nobody is written to.
 *
 *   GET  /                           { startsOn, months, orders, unreadable }
 *   POST /claims/:claimId/open       { note }
 *   POST /claims/:claimId/decision   { decision, reason, effectiveOn,
 *                                      termsBasis, version }
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  decideInactiveOrder,
  listInactiveOrders,
  openReviewByHand,
} from '../services/inactive-orders';
import { isIsoDate } from '../services/payout-flow/deadlines';
import { StaffTaskError } from '../services/staff-tasks';
import { INACTIVE_DECISIONS } from '../utils/inactive-order-rules';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('inactive_orders.decide')
);

async function answer(c: Context, run: () => Promise<object | void>) {
  try {
    return c.json({ success: true, ...(await run()) });
  } catch (error) {
    if (error instanceof z.ZodError)
      return c.json(
        {
          success: false,
          error: error.issues[0]?.message ?? 'Validation failed',
        },
        400
      );
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Inactive order request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const words = (missing: string) =>
  z
    .string({ required_error: missing, invalid_type_error: missing })
    .trim()
    .min(3, missing)
    .max(5000);
const openSchema = z.object({
  note: words('Write how the client was reminded'),
});
const decisionSchema = z.object({
  decision: z.enum(INACTIVE_DECISIONS, {
    errorMap: () => ({ message: 'Choose the decision' }),
  }),
  reason: words('Give the reason'),
  effectiveOn: z
    .string()
    .refine(isIsoDate, 'Enter a real date')
    .nullish()
    .transform((v) => v ?? null),
  termsBasis: z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((v) => v || null),
  version: z.number().int(),
});

const claimId = validateUuidParams('claimId');
const idOf = (c: Context) => c.req.param('claimId') as string;
const json = (c: Context) => c.req.json().catch(() => ({}));

router.get('/', (c) => answer(c, () => listInactiveOrders()));
router.post('/claims/:claimId/open', claimId, (c) =>
  answer(c, async () => {
    const { note } = openSchema.parse(await json(c));
    await openReviewByHand(idOf(c), note, c.get('user').id);
  })
);
router.post('/claims/:claimId/decision', claimId, (c) =>
  answer(c, async () =>
    decideInactiveOrder(
      idOf(c),
      decisionSchema.parse(await json(c)),
      c.get('user').id
    )
  )
);

export default router;
