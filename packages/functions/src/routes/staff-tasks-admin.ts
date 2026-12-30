/**
 * Staff tasks. Mounted at /api/admin/staff-tasks. (The unsent client
 * e-mails are a different list: /api/admin/client-updates/tasks.)
 *
 *   GET  /                 filters: claimId, owner (id | me | unassigned),
 *                          type (comma list), status (open | done |
 *                          cancelled | closed | all), due (overdue | today |
 *                          upcoming), dueFrom, dueTo, priority, limit,
 *                          offset → { tasks, total }
 *   GET  /assignees?type=  who can own a task of this type
 *   GET  /:id              { task, history }
 *   POST /                 create one by hand
 *   POST /:id/assign       { ownerId, reason?, expectedOwnerId? }
 *   POST /:id/due-date     { dueDate, reason }
 *   POST /:id/priority     { priority, reason? }
 *   POST /:id/hard-deadline { hardDeadline | null, reason }
 *   POST /:id/edit         { title, detail? }
 *   POST /:id/close        { note, outcome? }
 *   POST /:id/reopen       { reason }
 *
 *   POST /backfill         managers: { dryRun } → tasks for work that was
 *                          open before there were tasks; dryRun (default
 *                          true) only counts
 *
 * The caller role gets GET /, GET /:id, close and due-date, for the calls
 * assigned to them (middleware/caller-routes.ts and the service).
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
  StaffTaskError,
  StaffTaskSources,
  StaffTasksService,
} from '../services/staff-tasks';
import {
  STAFF_TASK_PRIORITIES,
  STAFF_TASK_STATUSES,
  STAFF_TASK_TYPE_KEYS,
  type StaffTaskType,
  type TaskViewer,
} from '../utils/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const viewerOf = async (c: Context): Promise<TaskViewer> => ({
  id: c.get('user').id,
  role: await staffRoleOf(c),
});

/** Validates, runs, and turns a refusal into its status. */
async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  input: unknown,
  run: (data: z.output<T>, viewer: TaskViewer) => Promise<object>,
  status: 200 | 201 = 200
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
    const result = await run(parsed.data, await viewerOf(c));
    return c.json({ success: true, ...result }, status);
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Staff tasks request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const body = (c: Context) => c.req.json().catch(() => ({}));
const id = (c: Context) => c.req.param('id') as string;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const note = z.string().trim().max(2000);
const type = z.enum(
  STAFF_TASK_TYPE_KEYS as [StaffTaskType, ...StaffTaskType[]]
);

const listSchema = z.object({
  claimId: z.string().uuid().optional(),
  owner: z.union([z.enum(['me', 'unassigned']), z.string().uuid()]).optional(),
  type: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(type))
    .optional(),
  status: z.enum([...STAFF_TASK_STATUSES, 'closed', 'all']).optional(),
  due: z.enum(['overdue', 'today', 'upcoming']).optional(),
  dueFrom: isoDate.optional(),
  dueTo: isoDate.optional(),
  priority: z.enum(STAFF_TASK_PRIORITIES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

router.get('/', (c) =>
  answer(c, listSchema, c.req.query(), ({ type: types, owner, ...f }, viewer) =>
    StaffTasksService.list(
      { ...f, types, owner: owner === 'me' ? viewer.id : owner },
      viewer
    )
  )
);

router.get('/assignees', (c) =>
  answer(c, z.object({ type }), c.req.query(), async (q) => ({
    assignees: await StaffTasksService.assignees(q.type),
  }))
);

router.get('/:id', validateUuidParams('id'), (c) =>
  answer(c, z.object({}), {}, (_, viewer) =>
    StaffTasksService.get(id(c), viewer)
  )
);

router.post('/backfill', requireCapability('tasks.manage'), async (c) =>
  answer(
    c,
    z.object({ dryRun: z.boolean().default(true) }),
    await body(c),
    (data, viewer) => StaffTaskSources.backfill(data.dryRun, viewer.id)
  )
);

const createSchema = z.object({
  claimId: z.string().uuid(),
  type,
  title: z.string().trim().min(1, 'Say what has to be done').max(200),
  detail: z.string().trim().max(5000).nullable().optional(),
  ownerId: z.string().uuid().nullable().optional(),
  dueDate: isoDate,
  hardDeadline: isoDate.nullable().optional(),
  priority: z.enum(STAFF_TASK_PRIORITIES).optional(),
  requestId: z.string().uuid().optional(),
});

router.post('/', async (c) =>
  answer(
    c,
    createSchema,
    await body(c),
    async (data, viewer) => ({
      task: await StaffTasksService.create(data, viewer),
    }),
    201
  )
);

const assignSchema = z.object({
  ownerId: z.string().uuid().nullable(),
  reason: note.nullable().optional(),
  expectedOwnerId: z.string().uuid().nullable().optional(),
});

router.post('/:id/assign', validateUuidParams('id'), async (c) =>
  answer(c, assignSchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.assign(id(c), data, viewer),
  }))
);

const dueDateSchema = z.object({ dueDate: isoDate, reason: note.default('') });

router.post('/:id/due-date', validateUuidParams('id'), async (c) =>
  answer(c, dueDateSchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.setDueDate(id(c), data, viewer),
  }))
);

const prioritySchema = z.object({
  priority: z.enum(STAFF_TASK_PRIORITIES),
  reason: note.nullable().optional(),
});

router.post('/:id/priority', validateUuidParams('id'), async (c) =>
  answer(c, prioritySchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.setPriority(id(c), data, viewer),
  }))
);

const hardDeadlineSchema = z.object({
  hardDeadline: isoDate.nullable(),
  reason: note.default(''),
});

router.post('/:id/hard-deadline', validateUuidParams('id'), async (c) =>
  answer(c, hardDeadlineSchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.setHardDeadline(id(c), data, viewer),
  }))
);

const editSchema = z.object({
  title: z.string().trim().min(1, 'Say what has to be done').max(200),
  detail: z.string().trim().max(5000).nullable().optional(),
});

router.post('/:id/edit', validateUuidParams('id'), async (c) =>
  answer(c, editSchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.edit(id(c), data, viewer),
  }))
);

const closeSchema = z.object({
  note: note.default(''),
  outcome: z.enum(['done', 'cancelled']).optional(),
});

router.post('/:id/close', validateUuidParams('id'), async (c) =>
  answer(c, closeSchema, await body(c), async (data, viewer) => ({
    task: await StaffTasksService.close(id(c), data, viewer),
  }))
);

router.post('/:id/reopen', validateUuidParams('id'), async (c) =>
  answer(
    c,
    z.object({ reason: note.default('') }),
    await body(c),
    async (data, viewer) => ({
      task: await StaffTasksService.reopen(id(c), data, viewer),
    })
  )
);

export default router;
