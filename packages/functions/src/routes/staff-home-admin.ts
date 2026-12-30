/**
 * Home of the staff admin. Mounted at /api/admin/staff-home.
 *
 *   POST /visit         the person looks at Home → { landingTab, newSince }
 *   PUT  /landing       { tab } the tab Home opens on
 *   GET  /my-work       ?scope=mine | unassigned → own open tasks, counts,
 *                       filters
 *   POST /assign        { ownerId | 'me', reason?, tasks: [{ id,
 *                       expectedOwnerId }] } → a result per task
 *
 * Managers only (capability team.view):
 *   GET  /team          counts per staff member, unassigned, total
 *   GET  /team/tasks    ?owner=<id> | unassigned | former | all
 *   GET  /interventions unassigned, escalated overdue and urgent work, and
 *                       under `firm` what is late at the law firm
 *
 * The caller role gets my-work and visit (middleware/caller-routes.ts).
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
import { StaffTaskError } from '../services/staff-tasks';
import { assignTasks } from '../services/staff-tasks/bulk-assign';
import {
  HOME_TABS,
  StaffHomeStateService,
  mayOpenTab,
} from '../services/staff-tasks/home-state';
import { LawFirmMonitorService } from '../services/law-firm-monitor';
import { StaffQueueService } from '../services/staff-tasks/queue';
import { forbiddenMessage } from '../utils/staff-roles';
import type { TaskViewer } from '../utils/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

/** Validates, runs, and turns a refusal into its status. */
async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  input: unknown,
  run: (data: z.output<T>, viewer: TaskViewer) => Promise<object>
): Promise<Response> {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        details: parsed.error.flatten(),
      },
      400
    );
  try {
    const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
    return c.json({ success: true, ...(await run(parsed.data, viewer)) });
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Staff home request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const body = (c: Context) => c.req.json().catch(() => ({}));
const managers = requireCapability('team.view');

router.post('/visit', (c) =>
  answer(c, z.object({}), {}, (_, viewer) =>
    StaffHomeStateService.visit(viewer)
  )
);

router.put('/landing', async (c) =>
  answer(
    c,
    z.object({ tab: z.enum(HOME_TABS) }),
    await body(c),
    async ({ tab }, viewer) => {
      if (!mayOpenTab(viewer, tab))
        throw new StaffTaskError(
          forbiddenMessage('team.view'),
          403,
          'role_forbidden'
        );
      return StaffHomeStateService.setLandingTab(viewer, tab);
    }
  )
);

router.get('/my-work', (c) =>
  answer(
    c,
    z.object({ scope: z.enum(['mine', 'unassigned']).default('mine') }),
    c.req.query(),
    ({ scope }, viewer) => StaffQueueService.myWork(viewer, scope)
  )
);

const assignSchema = z.object({
  ownerId: z.union([z.literal('me'), z.string().uuid()]),
  reason: z.string().trim().max(2000).nullable().optional(),
  tasks: z
    .array(
      z.object({
        id: z.string().uuid(),
        expectedOwnerId: z.string().uuid().nullable(),
      })
    )
    .min(1, 'Select at least one task')
    .max(200, 'Select 200 tasks at most'),
});

router.post('/assign', async (c) =>
  answer(c, assignSchema, await body(c), ({ ownerId, ...input }, viewer) =>
    assignTasks(
      { ...input, ownerId: ownerId === 'me' ? viewer.id : ownerId },
      viewer
    )
  )
);

router.get('/team', managers, (c) =>
  answer(c, z.object({}), {}, () => StaffQueueService.team())
);

router.get('/team/tasks', managers, (c) =>
  answer(
    c,
    z.object({
      owner: z.union([
        z.enum(['unassigned', 'former', 'all']),
        z.string().uuid(),
      ]),
    }),
    c.req.query(),
    ({ owner }, viewer) => StaffQueueService.teamTasks(owner, viewer)
  )
);

router.get('/interventions', managers, (c) =>
  answer(c, z.object({}), {}, async (_, viewer) => {
    const [list, firm] = await Promise.all([
      StaffQueueService.interventions(viewer),
      LawFirmMonitorService.exceptions(),
    ]);
    return { ...list, firm };
  })
);

export default router;
