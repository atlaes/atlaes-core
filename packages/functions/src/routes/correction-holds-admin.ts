/**
 * Hold and resume of a released GPR case for a correction (launch handover
 * v1.2 ch. 03; services/correction-holds.ts). Mounted at
 * /api/admin/correction-holds; closed to the caller role
 * (middleware/caller-routes.ts). Nothing here writes to the law firm.
 *
 *   GET  /claims/:claimId         CorrectionHoldState
 *   POST /claims/:claimId/open    { reason }
 *   POST /claims/:claimId/answer  { holdId, answer, copiesSetAside?,
 *                                   postedVersion?, note }
 *   POST /claims/:claimId/resume  { holdId }
 *   POST /claims/:claimId/settle  { holdId, outcome }   managers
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
  CorrectionHoldsService as Service,
  type CorrectionHoldState,
} from '../services/correction-holds';
import { StaffTaskError } from '../services/staff-tasks';
import type { TaskViewer } from '../utils/staff-tasks';
import { logger } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (
    claimId: string,
    data: z.output<T>,
    viewer: TaskViewer
  ) => Promise<CorrectionHoldState>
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
    const correctionHold = await run(
      c.req.param('claimId') as string,
      parsed.data,
      viewer
    );
    return c.json({ success: true, correctionHold });
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    // The text of a query error can carry the reason or a note: only its kind.
    logger.error('Correction hold request failed', {
      name: error instanceof Error ? error.name : 'unknown',
      code: (error as { code?: unknown })?.code,
    });
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const required = (message: string, max = 5000) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const holdId = z.string({ required_error: 'Reload the page' }).uuid();

const openSchema = z.object({
  reason: required('Write why the case is held'),
});
const answerSchema = z.object({
  holdId,
  answer: z.enum(['not_posted', 'posted']),
  copiesSetAside: z.boolean().optional(),
  postedVersion: z.number().int().positive().nullish(),
  note: required('Write who at the law firm answered, when and how'),
});
const resumeSchema = z.object({ holdId });
const settleSchema = z.object({
  holdId,
  outcome: required('Write what was done about the posted application'),
});

const claim = validateUuidParams('claimId');
const manages = requireCapability('correction_holds.manage');
const settles = requireCapability('correction_holds.settle');

router.get('/claims/:claimId', claim, (c) =>
  answer(c, z.object({}), (id, _, viewer) => Service.state(id, viewer))
);
router.post('/claims/:claimId/open', claim, manages, (c) =>
  answer(c, openSchema, (id, data, viewer) => Service.open(id, data, viewer))
);
router.post('/claims/:claimId/answer', claim, manages, (c) =>
  answer(c, answerSchema, (id, data, viewer) =>
    Service.answer(id, data, viewer)
  )
);
router.post('/claims/:claimId/resume', claim, manages, (c) =>
  answer(c, resumeSchema, (id, data, viewer) =>
    Service.resume(id, data, viewer)
  )
);
router.post('/claims/:claimId/settle', claim, settles, (c) =>
  answer(c, settleSchema, (id, data, viewer) =>
    Service.settle(id, data, viewer)
  )
);

export default router;
