/**
 * Objections against a rejection by the pension office (launch handover
 * v1.2 ch. 06). Mounted at /api/admin/objections; closed to the caller role
 * (middleware/caller-routes.ts). `:id` is the rejection. That an objection
 * was filed is recorded with POST /api/admin/rejections/:id/disposition,
 * not here. Every answer is the ObjectionView.
 *
 *   GET  /:id
 *   PUT  /:id/agreement { version, agreedOn, scope, costs }
 *   POST /:id/start     an objection filed before this feature
 *   POST /:id/review    { version, decision, note }: the six-month review
 *   POST /:id/outcome   { version, outcome, decidedOn, note }
 *   POST /:id/reopen    { version, reason }: the outcome was a mistake
 *
 * The review needs `internal_reviews.answer`, every other change
 * `rejections.decide` (managers).
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ObjectionsService as Service } from '../services/objections';
import { isIsoDate } from '../services/payout-flow/deadlines';
import { StaffTaskError } from '../services/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';
import { OBJECTION_OUTCOMES, REVIEW_DECISIONS } from '../utils/objections';
import type { TaskViewer } from '../utils/staff-tasks';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

/** Runs the change, then answers with the record as it is now. */
const run =
  (work: (id: string, body: unknown, viewer: TaskViewer) => Promise<void>) =>
  async (c: Context): Promise<Response> => {
    try {
      const id = c.req.param('id') as string;
      const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
      const body =
        c.req.method === 'GET' ? null : await c.req.json().catch(() => ({}));
      await work(id, body, viewer);
      return c.json({ success: true, ...(await Service.view(id, viewer)) });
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
      logger.error('Objection request failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const day = (label: string) =>
  z
    .string({
      required_error: `Enter ${label}`,
      invalid_type_error: `Enter ${label}`,
    })
    .refine(isIsoDate, `Enter ${label}`);
const words = (missing: string) =>
  z
    .string({ required_error: missing, invalid_type_error: missing })
    .trim()
    .min(1, missing)
    .max(5000, 'Use at most 5000 characters');
const version = z.number().int();

const agreementSchema = z.object({
  version: version.nullable(),
  agreedOn: day('the day the client agreed'),
  scope: words('Write what was explained: scope and options'),
  costs: words('Write the costs, or that there are none'),
});
const reviewSchema = z.object({
  version,
  decision: z.enum(REVIEW_DECISIONS, {
    errorMap: () => ({ message: 'Choose: ask the pension office, or wait' }),
  }),
  note: words('Write why'),
});
const outcomeSchema = z.object({
  version,
  outcome: z.enum(OBJECTION_OUTCOMES, {
    errorMap: () => ({ message: 'Choose the outcome' }),
  }),
  decidedOn: day('the day of the outcome'),
  note: z
    .string()
    .trim()
    .max(5000, 'Use at most 5000 characters')
    .nullish()
    .transform((v) => v || null),
});
const reopenSchema = z.object({
  version,
  reason: words('Write why the outcome was wrong'),
});

const id = validateUuidParams('id');
const decides = requireCapability('rejections.decide');

router.get(
  '/:id',
  id,
  run(async () => undefined)
);
router.put(
  '/:id/agreement',
  id,
  decides,
  run((r, body, viewer) =>
    Service.agreement(r, agreementSchema.parse(body), viewer)
  )
);
router.post(
  '/:id/start',
  id,
  decides,
  run((r, _body, viewer) => Service.start(r, viewer))
);
router.post(
  '/:id/review',
  id,
  requireCapability('internal_reviews.answer'),
  run((r, body, viewer) => Service.review(r, reviewSchema.parse(body), viewer))
);
router.post(
  '/:id/outcome',
  id,
  decides,
  run((r, body, viewer) =>
    Service.outcome(r, outcomeSchema.parse(body), viewer)
  )
);
router.post(
  '/:id/reopen',
  id,
  decides,
  run((r, body, viewer) => Service.reopen(r, reopenSchema.parse(body), viewer))
);

export default router;
