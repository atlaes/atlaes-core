/**
 * Payment portal of the SummitFX operator (launch task 114). Mounted at
 * /api/summitfx. Every request checks, in this order: the role, that the
 * operator has not been removed, the two-factor sign-in, and that a manager
 * has the portal switched on. Which payouts are open is decided per request
 * in services/summitfx-portal.
 *
 *   GET  /me                        { enabled, historyDays }
 *   GET  /payouts?q=                { today, items, stopped }
 *   GET  /payouts/:id               { item } | { sent }
 *   POST /payouts/:id/recipient     { instructionVersion, field? }: full
 *                                   bank details, logged without them
 *   POST /payouts/:id/setup         { instructionVersion }
 *   POST /payouts/:id/booking       { instructionVersion, bookedOn,
 *                                     allocations, receiptConfirmed }
 *   POST /payouts/:id/dispatch      { instructionVersion, attempt, ... }
 *   POST /payouts/:id/question      { instructionVersion, message }
 *   GET  /history?q=                { items }
 */

import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { PAYMENT_OPERATOR } from '../middleware/payment-operator';
import { requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import type { SummitFxPortalSetting } from '../services/ops-settings';
import { PayoutFlowError } from '../services/payout-flow';
import { isIsoDate } from '../services/payout-flow/deadlines';
import { SummitFxPortalService as Service } from '../services/summitfx-portal';
import { isActiveOperator } from '../services/summitfx-portal/operators';
import { requirePortalSecurity } from '../services/totp/portal-guard';
import { logger, toErrorMeta } from '../utils/logger';

type Vars = { Variables: { user: any; summitfx: SummitFxPortalSetting } };
const router = new Hono<Vars>();

const activeOperator = async (c: Context, next: Next) => {
  try {
    if (!(await isActiveOperator(c.get('user').id)))
      return c.json({ success: false, error: 'Forbidden' }, 403);
  } catch (error) {
    logger.error('Payment portal access check failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Access check failed' }, 503);
  }
  return next();
};

const portalSetting = async (c: Context, next: Next) => {
  let setting: SummitFxPortalSetting;
  try {
    setting = await Service.setting();
  } catch (error) {
    logger.error('Payment portal setting not readable', toErrorMeta(error));
    return c.json({ success: false, error: 'Access check failed' }, 503);
  }
  if (!setting.enabled && !c.req.path.endsWith('/summitfx/me'))
    return c.json(
      {
        success: false,
        error: 'The payment portal is switched off at the moment.',
        code: 'portal_off',
      },
      403
    );
  c.set('summitfx', setting);
  c.header('Cache-Control', 'no-store');
  return next();
};

router.use(
  '*',
  authMiddleware,
  requireRole(PAYMENT_OPERATOR),
  activeOperator,
  requirePortalSecurity,
  portalSetting
);

const run =
  (work: (c: Context<Vars>, actor: { id: string }) => Promise<object>) =>
  async (c: Context): Promise<Response> => {
    try {
      const actor = { id: c.get('user').id as string };
      return c.json({
        success: true,
        ...(await work(c as Context<Vars>, actor)),
      });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof PayoutFlowError)
        return c.json(
          { success: false, error: error.message, code: error.code },
          error.status
        );
      logger.error('Payment portal request failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const id = (c: Context) => c.req.param('id') as string;
const body = async <T extends z.ZodTypeAny>(
  c: Context,
  schema: T
): Promise<z.output<T>> =>
  schema.parse(await c.req.json().catch(() => ({})));
const day = (label: string) =>
  z
    .string({
      required_error: `Enter ${label}`,
      invalid_type_error: `Enter ${label}`,
    })
    .refine(isIsoDate, `Enter ${label}`);
const money = (label: string) =>
  z
    .number({
      required_error: `Enter ${label}`,
      invalid_type_error: `Enter ${label}`,
    })
    .positive(`Enter ${label}`)
    .max(999_999_999_999, `Check ${label}`)
    .refine(
      (v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.001,
      'Use no more than two decimals'
    );
const version = z.number().int().min(1);
const confirmed = (message: string) =>
  z.literal(true, { errorMap: () => ({ message }) });

const versionSchema = z.object({ instructionVersion: version });
const recipientSchema = versionSchema.extend({
  field: z.string().max(60).optional(),
});
const bookingSchema = versionSchema.extend({
  bookedOn: day('the booking date'),
  allocations: z
    .array(z.object({ lineId: z.string().uuid(), amountEur: z.number() }))
    .min(1, 'Confirm the funding transfers')
    .max(50),
  receiptConfirmed: confirmed(
    'Confirm that every funding transfer has arrived in full'
  ),
});
const dispatchSchema = versionSchema.extend({
  attempt: z.number().int().min(0),
  amountEur: money('the euro amount exchanged'),
  amount: money('the final amount sent'),
  currency: z.string().trim().length(3, 'Enter the currency'),
  sentOn: day('the day the payment was sent'),
  expectedArrival: day('a valid arrival date').nullable().default(null),
  recipientConfirmed: confirmed(
    'Confirm that the payment went to the recipient shown'
  ),
});
const questionSchema = versionSchema.extend({
  message: z
    .string({ required_error: 'Enter what is missing' })
    .trim()
    .min(3, 'Enter what is missing')
    .max(2000),
});

const search = (c: Context) => c.req.query('q')?.slice(0, 100);

router.get(
  '/me',
  run(async (c) => {
    const { enabled, historyDays } = c.get('summitfx');
    return { enabled, historyDays };
  })
);
router.get(
  '/payouts',
  run((c, actor) => Service.list(actor, search(c)))
);
router.get(
  '/payouts/:id',
  validateUuidParams('id'),
  run((c, actor) =>
    Service.one(actor, id(c), c.get('summitfx').historyDays)
  )
);
router.post(
  '/payouts/:id/recipient',
  validateUuidParams('id'),
  run(async (c, actor) =>
    Service.recipient(actor, id(c), await body(c, recipientSchema))
  )
);
router.post(
  '/payouts/:id/setup',
  validateUuidParams('id'),
  run(async (c, actor) =>
    Service.setUp(
      actor,
      id(c),
      (await body(c, versionSchema)).instructionVersion
    )
  )
);
router.post(
  '/payouts/:id/booking',
  validateUuidParams('id'),
  run(async (c, actor) =>
    Service.book(actor, id(c), await body(c, bookingSchema))
  )
);
router.post(
  '/payouts/:id/dispatch',
  validateUuidParams('id'),
  run(async (c, actor) =>
    Service.dispatch(actor, id(c), await body(c, dispatchSchema))
  )
);
router.post(
  '/payouts/:id/question',
  validateUuidParams('id'),
  run(async (c, actor) =>
    Service.ask(actor, id(c), await body(c, questionSchema))
  )
);
router.get(
  '/history',
  run(async (c, actor) => ({
    items: await Service.history(
      actor,
      c.get('summitfx').historyDays,
      search(c)
    ),
  }))
);

export default router;
