/**
 * Absence and cover (Settings). Mounted at /api/admin/staff-cover; managers
 * only, for everyone and for themselves: an absence hands work to a
 * colleague, which is a manager's decision.
 *
 *   GET  /                      { staff, absences } (today and later)
 *   PUT  /substitutes/:userId   { substituteId | null } the usual one
 *   POST /absences              { userId, startsOn, endsOn, substituteId? }
 *   PUT  /absences/:id          { startsOn, endsOn, substituteId? }
 *   POST /absences/:id/end      ends or cancels it at once
 *   POST /calls                 { userId, substituteId? } cover the calls
 *                               now, by default by oneself, until ended
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { StaffCoverError, StaffCoverService } from '../services/staff-cover';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('tasks.manage')
);

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>, actorId: string) => Promise<object | void>
): Promise<Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
      },
      400
    );
  try {
    const result = await run(parsed.data, c.get('user').id);
    return c.json({ success: true, ...(result ?? {}) });
  } catch (error) {
    if (error instanceof StaffCoverError)
      return c.json({ success: false, error: error.message }, error.status);
    logger.error('Staff cover request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const person = z.string().uuid('Choose someone from the staff list');
const substituteId = person.nullable().optional();
const dates = {
  startsOn: z.string({ required_error: 'Enter the first day' }),
  endsOn: z.string({ required_error: 'Enter the last day' }),
  substituteId,
};

router.get('/', (c) => answer(c, z.object({}), StaffCoverService.overview));

router.put('/substitutes/:userId', validateUuidParams('userId'), (c) =>
  answer(c, z.object({ substituteId: person.nullable() }), (d, actor) =>
    StaffCoverService.setUsualSubstitute(
      param(c, 'userId'),
      d.substituteId,
      actor
    )
  )
);

router.post('/absences', (c) =>
  answer(
    c,
    z.object({ userId: person, ...dates }),
    async ({ userId, ...d }, actor) => ({
      absence: await StaffCoverService.addAbsence(userId, d, actor),
    })
  )
);

router.put('/absences/:id', validateUuidParams('id'), (c) =>
  answer(c, z.object(dates), async (d, actor) => ({
    absence: await StaffCoverService.changeAbsence(param(c, 'id'), d, actor),
  }))
);

router.post('/absences/:id/end', validateUuidParams('id'), (c) =>
  answer(c, z.object({}), (_, actor) =>
    StaffCoverService.end(param(c, 'id'), actor)
  )
);

router.post('/calls', (c) =>
  answer(c, z.object({ userId: person, substituteId }), async (d, actor) => ({
    absence: await StaffCoverService.coverCalls(
      d.userId,
      d.substituteId ?? null,
      actor
    ),
  }))
);

export default router;
