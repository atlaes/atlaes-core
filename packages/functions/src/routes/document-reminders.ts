/**
 * What a client still owes and the reminders for it
 * (services/client-reminders).
 *
 * Client, inside /api/claims, own claims only:
 *   GET  /:id/identity/questions            what they asked about the A1002
 *   POST /:id/identity/help                 { message? }
 *   POST /:id/identity/more-time            { expectedDate }
 *
 * Admin, at /api/admin/document-reminders:
 *   GET  /claims/:claimId
 *   POST /claims/:claimId    { kind, subjectKey, action, … }
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  askFormHelp,
  askFormMoreTime,
  ClientReminderError,
  formQuestions,
} from '../services/client-reminders/client';
import {
  changeReminder,
  remindersView,
} from '../services/client-reminders/staff';
import { LIMITS } from '../services/client-requests/rules';
import { logger, toErrorMeta } from '../utils/logger';

async function answer(
  c: Context,
  run: () => Promise<object>
): Promise<Response> {
  try {
    return c.json({ success: true, ...(await run()) });
  } catch (error) {
    if (error instanceof ClientReminderError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Document reminder request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const parse = async <T extends z.ZodTypeAny>(
  c: Context,
  schema: T
): Promise<z.output<T>> => {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    throw new ClientReminderError(
      parsed.error.issues[0]?.message ?? 'Invalid input',
      400
    );
  return parsed.data;
};

const own = (c: Context) =>
  [c.req.param('id') as string, c.get('user').id as string] as const;

export const identityQuestionRoutes = new Hono();

identityQuestionRoutes.get(
  '/:id/identity/questions',
  authMiddleware,
  validateUuidParams('id'),
  (c) => answer(c, async () => ({ questions: await formQuestions(...own(c)) }))
);

const helpSchema = z.object({
  message: z.string().trim().max(LIMITS.help).nullish(),
});
identityQuestionRoutes.post(
  '/:id/identity/help',
  authMiddleware,
  validateUuidParams('id'),
  (c) =>
    answer(c, async () => {
      const { message } = await parse(c, helpSchema);
      return { questions: await askFormHelp(...own(c), message || null) };
    })
);

const moreTimeSchema = z.object({ expectedDate: z.string().max(10) });
identityQuestionRoutes.post(
  '/:id/identity/more-time',
  authMiddleware,
  validateUuidParams('id'),
  (c) =>
    answer(c, async () => {
      const { expectedDate } = await parse(c, moreTimeSchema);
      return { questions: await askFormMoreTime(...own(c), expectedDate) };
    })
);

const admin = new Hono();
admin.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('customer.contact')
);

admin.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, async () => ({
    reminders: await remindersView(c.req.param('claimId') as string),
  }))
);

const where = {
  kind: z.string().max(40),
  subjectKey: z.string().max(150),
};
const changeSchema = z.discriminatedUnion('action', [
  z.object({
    ...where,
    action: z.literal('pause'),
    until: z.string().max(10).nullable(),
  }),
  z.object({ ...where, action: z.literal('help_done') }),
  z.object({
    ...where,
    action: z.literal('followed_up'),
    note: z.string().max(1000),
    againOn: z.string().max(10),
  }),
]);

admin.post('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, async () => {
    const { kind, subjectKey, ...change } = await parse(c, changeSchema);
    return {
      reminders: await changeReminder(
        c.req.param('claimId') as string,
        c.get('user').id,
        { kind, subjectKey },
        change
      ),
    };
  })
);

export default admin;
