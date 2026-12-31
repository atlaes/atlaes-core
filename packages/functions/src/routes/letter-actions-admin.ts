/**
 * Actions of a DRV letter (services/letter-actions). Mounted in
 * `adminLetters` (/api/admin/letters), which has the login and the staff
 * check; callers do not get in there. Requests to the client are asked at
 * /api/admin/client-requests with the letter's id. Every answer is the list
 * as it is now.
 *
 *   GET   /:id/actions
 *   POST  /:id/actions                   add
 *   POST  /:id/actions/review            { note, blankPages? }
 *   POST  /:id/actions/office            { office, eventDate, note? }
 *   POST  /:id/actions/links             { actionId, role, deadline?, … }
 *   PATCH /:id/actions/:actionId
 *   POST  /:id/actions/:actionId/settle  { result, outcome, evidence? }
 *   POST  /:id/actions/:actionId/reopen  { reason }
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { staffRoleOf } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ADDABLE_KINDS, type LetterActionKind } from '../utils/letter-actions';
import { REQUEST_PERSONS } from '../services/drv-letters/read-facts';
import { LetterActionsService } from '../services/letter-actions';
import { LetterError } from '../services/law-firm-letters';
import { StaffTaskError } from '../services/staff-tasks';

export const letterActionRoutes = new Hono();

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const some = (max: number) => z.string().trim().max(max).nullish();
const needed = (message: string, max = 2000) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);

const fields = {
  title: some(160),
  required: z.boolean().optional(),
  person: z.enum(REQUEST_PERSONS).nullish(),
  period: some(120),
  instructions: some(4000),
  officeDeadline: date.nullish(),
  dueDate: date.nullish(),
  ownerId: z.string().uuid().nullish(),
};
const addInput = z.object({
  ...fields,
  id: z.string().uuid().optional(),
  kind: z.enum(ADDABLE_KINDS as [LetterActionKind]),
  outcome: some(2000),
  evidence: some(2000),
});
const changeInput = z.object({
  ...fields,
  deadlineLetterId: z.string().uuid().nullish(),
  reason: some(1000),
});
const settleInput = z.object({
  result: z.enum(['done', 'not_needed']),
  outcome: needed('Say what was done, or why nothing has to be done'),
  evidence: some(2000),
});
const reviewInput = z.object({
  note: needed('A note is required'),
  blankPages: z.array(z.number().int().min(1)).max(500).optional(),
});
const officeInput = z.object({
  office: needed('Choose the new office', 200),
  eventDate: date,
  note: some(1000),
});
const linkInput = z.object({
  actionId: z.string().uuid(),
  role: z.enum(['reminder', 'original']),
  deadline: date.nullish(),
  letterDate: date.nullish(),
  urgent: z.boolean().optional(),
  note: some(1000),
});

const id = (c: Context) => c.req.param('id') as string;
const actionId = (c: Context) => c.req.param('actionId') as string;
const me = (c: Context) => {
  const user = c.get('user');
  return { id: user.id as string, email: user.email as string };
};

const handler =
  <T extends z.ZodTypeAny>(
    schema: T | null,
    work: (c: Context, input: z.output<T>) => Promise<object | void>
  ) =>
  async (c: Context) => {
    try {
      const input = schema?.parse(await c.req.json().catch(() => ({})));
      const result = await work(c, input);
      const actions = await LetterActionsService.list(id(c));
      return c.json({ success: true, ...actions, ...(result ?? {}) });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof LetterError || error instanceof StaffTaskError)
        return c.json(
          {
            success: false,
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
          },
          error.status
        );
      logger.error('Letter action failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save' }, 500);
    }
  };

const ofLetter = validateUuidParams('id');
const ofAction = validateUuidParams('id', 'actionId');

letterActionRoutes.get(
  '/:id/actions',
  ofLetter,
  handler(null, async () => undefined)
);
letterActionRoutes.post(
  '/:id/actions',
  ofLetter,
  handler(addInput, (c, input) => LetterActionsService.add(id(c), input, me(c)))
);
letterActionRoutes.post(
  '/:id/actions/review',
  ofLetter,
  handler(reviewInput, (c, input) =>
    LetterActionsService.reviewed(id(c), input, me(c))
  )
);
letterActionRoutes.post(
  '/:id/actions/office',
  ofLetter,
  handler(officeInput, async (c, input) => ({
    transfer: await LetterActionsService.changeOffice(id(c), input, me(c)),
  }))
);
letterActionRoutes.post(
  '/:id/actions/links',
  ofLetter,
  handler(linkInput, (c, input) =>
    LetterActionsService.link(id(c), input, me(c))
  )
);
letterActionRoutes.patch(
  '/:id/actions/:actionId',
  ofAction,
  handler(changeInput, async (c, input) =>
    LetterActionsService.change(id(c), actionId(c), input, {
      id: me(c).id,
      role: await staffRoleOf(c),
    })
  )
);
letterActionRoutes.post(
  '/:id/actions/:actionId/settle',
  ofAction,
  handler(settleInput, (c, input) =>
    LetterActionsService.settle(id(c), actionId(c), input, me(c))
  )
);
letterActionRoutes.post(
  '/:id/actions/:actionId/reopen',
  ofAction,
  handler(z.object({ reason: needed('Give the reason', 1000) }), (c, input) =>
    LetterActionsService.reopen(id(c), actionId(c), input.reason, me(c))
  )
);
