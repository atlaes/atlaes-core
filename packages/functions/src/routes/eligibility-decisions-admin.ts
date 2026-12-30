/**
 * Eligibility of a GPR claim after the order (launch handover v1.2 ch. 03).
 * Mounted at /api/admin/eligibility-decisions; closed to the caller role
 * (middleware/caller-routes.ts). Nothing here writes to the client.
 *
 *   GET  /claims/:claimId           EligibilityState
 *   POST /claims/:claimId/requests  { finding, reviewerId?, requestId? }
 *   POST /claims/:claimId/decisions { outcome, reason, earliestFilingDate?,
 *                                     confirmed?, filingState? }
 *   POST /claims/:claimId/reopen    { reason, nextAction }
 *
 * The last two need the capability `claims.decide` (managers).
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
import {
  EligibilityDecisionsService as Service,
  type EligibilityState,
} from '../services/eligibility-decisions';
import { StaffTaskError } from '../services/staff-tasks';
import type { TaskViewer } from '../utils/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (
    claimId: string,
    data: z.output<T>,
    viewer: TaskViewer
  ) => Promise<EligibilityState>
): Promise<Response> {
  const input =
    c.req.method === 'GET' ? {} : await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
      },
      400
    );
  try {
    const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
    const eligibility = await run(
      c.req.param('claimId') as string,
      parsed.data,
      viewer
    );
    return c.json({ success: true, eligibility });
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Eligibility request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);

const requestSchema = z.object({
  finding: required('Say what speaks against the claim', 4900),
  reviewerId: z.string().uuid().nullish(),
  requestId: z.string().uuid().nullish(),
});
const decisionSchema = z.object({
  outcome: z.enum([
    'eligible',
    'eligible_later',
    'closed_ineligible',
    'closed_office_rejection',
  ]),
  reason: required('Write the reason', 5000),
  earliestFilingDate: z.string().nullish(),
  confirmed: z.boolean().optional(),
  filingState: z
    .enum(['not_released', 'released', 'downloaded', 'posted'])
    .nullish(),
});
const reopenSchema = z.object({
  reason: required('Write why the claim is opened again', 5000),
  nextAction: required('Write the next action', 200),
});

const claim = validateUuidParams('claimId');
const decides = requireCapability('claims.decide');

router.get('/claims/:claimId', claim, (c) =>
  answer(c, z.object({}), (id, _, viewer) => Service.state(id, viewer))
);
router.post('/claims/:claimId/requests', claim, (c) =>
  answer(c, requestSchema, (id, data, viewer) =>
    Service.request(id, data, viewer)
  )
);
router.post('/claims/:claimId/decisions', claim, decides, (c) =>
  answer(c, decisionSchema, (id, data, viewer) =>
    Service.decide(id, data, viewer)
  )
);
router.post('/claims/:claimId/reopen', claim, decides, (c) =>
  answer(c, reopenSchema, (id, data, viewer) =>
    Service.reopen(id, data, viewer)
  )
);

export default router;
