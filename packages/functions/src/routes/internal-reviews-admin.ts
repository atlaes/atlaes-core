/**
 * Internal reviews of GPR claims. Mounted at /api/admin/internal-reviews.
 * Closed to the caller role (middleware/caller-routes.ts), open on closed
 * cases (middleware/closed-case-guard.ts). Nothing here sends anything.
 *
 *   GET  /options                    { reviewers, defaultReviewerId }
 *   GET  /claims/:claimId            { reviews }, newest first
 *   POST /claims/:claimId/requests   { question, passage?, letterId?,
 *                                      reviewerId?, requestId? }
 *   POST /claims/:claimId/decisions  { decision, adviceFrom, adviceOn,
 *                                      adviceChannel, question?, passage?,
 *                                      requestId? }
 *   POST /:id/answer                 managers: { answer }
 *   POST /:id/corrections            { answer }, kept beside the first one
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireRole, staffRoleOf } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { StaffTaskError } from '../services/staff-tasks';
import {
  ADVICE_CHANNELS,
  InternalReviewsService,
} from '../services/staff-tasks/internal-reviews';
import type { TaskViewer } from '../utils/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>, viewer: TaskViewer) => Promise<object>,
  status: 200 | 201 = 200
): Promise<Response> {
  const input =
    c.req.method === 'GET' ? {} : await c.req.json().catch(() => ({}));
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
    const result = await run(parsed.data, viewer);
    return c.json({ success: true, ...result }, status);
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Internal review request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const optional = (max: number) => z.string().trim().max(max).nullish();
const nothing = z.object({});

const requestSchema = z.object({
  question: required('Write your question', 5000),
  passage: optional(10000),
  letterId: z.string().uuid().nullish(),
  reviewerId: z.string().uuid().nullish(),
  requestId: z.string().uuid().nullish(),
});

const decisionSchema = z.object({
  decision: required('Write what was decided', 10000),
  adviceFrom: required('Say who gave the advice', 200),
  adviceOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  adviceChannel: z.enum(ADVICE_CHANNELS),
  question: optional(5000),
  passage: optional(10000),
  requestId: z.string().uuid().nullish(),
});

const answerSchema = z.object({ answer: required('Write the answer', 10000) });

router.get('/options', (c) =>
  answer(c, nothing, (_, viewer) => InternalReviewsService.options(viewer))
);

router.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, nothing, async (_, viewer) => ({
    reviews: await InternalReviewsService.list(param(c, 'claimId'), viewer),
  }))
);

router.post('/claims/:claimId/requests', validateUuidParams('claimId'), (c) =>
  answer(
    c,
    requestSchema,
    async (data, viewer) => ({
      review: await InternalReviewsService.ask(
        param(c, 'claimId'),
        data,
        viewer
      ),
    }),
    201
  )
);

router.post('/claims/:claimId/decisions', validateUuidParams('claimId'), (c) =>
  answer(
    c,
    decisionSchema,
    async (data, viewer) => ({
      review: await InternalReviewsService.record(
        param(c, 'claimId'),
        data,
        viewer
      ),
    }),
    201
  )
);

router.post('/:id/answer', validateUuidParams('id'), (c) =>
  answer(c, answerSchema, async (data, viewer) => ({
    review: await InternalReviewsService.answer(param(c, 'id'), data, viewer),
  }))
);

router.post('/:id/corrections', validateUuidParams('id'), (c) =>
  answer(c, answerSchema, async (data, viewer) => ({
    review: await InternalReviewsService.correct(param(c, 'id'), data, viewer),
  }))
);

export default router;
