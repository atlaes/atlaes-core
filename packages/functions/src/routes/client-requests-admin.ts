/**
 * Requests to the client on the claim page (services/client-requests).
 * Mounted at /api/admin/client-requests. GPR claims only; closed to the
 * caller role. Reading: anyone who works on cases. Changing: whoever may
 * set a task in the client's account (`customer.contact`). On a restricted
 * closed case only reading (middleware/closed-case-guard.ts).
 *
 *   GET  /claims/:claimId        { applicable, requests, versions,
 *                                  documentRoles }
 *   GET  /claims/:claimId/suggested-date?officeDeadline=
 *                                { suggestedDate, staffFirst }
 *   POST /claims/:claimId        ask: { items: [{ title?, text, accepts,
 *                                  documentRole?, part? }], dueDate?,
 *                                  officeDeadline?, letterId?,
 *                                  formDocumentId?, message? }
 *   POST /claims/:claimId/form   multipart: file, a form to fill in
 *   POST /:id/accept             { note?, makeCurrent? }
 *   POST /:id/files/:documentId/remove  { reason }: one wrong file out of
 *                                  this round
 *   POST /:id/close              { reason }
 *   POST /:id/reopen             { reason, part?, accepts?, dueDate?,
 *                                  officeDeadline?, message? }
 *   POST /:id/dates              { dueDate?, officeDeadline?, reason }
 *   POST /:id/settle             { what: help | more_time, note }
 *
 * `message` { subject, body }: the e-mail staff checked; without it nothing
 * is sent (a correction sends its own when it is reopened). One e-mail per
 * round of a request: a repeated call answers `emailedBefore`.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ClientRequestError, LIMITS } from '../services/client-requests';
import {
  StaffRequests,
  type StaffActor,
} from '../services/client-requests/staff';
import { REQUEST_KINDS, type LetterActionKind } from '../utils/letter-actions';
import { CLIENT_MESSAGE_LIMITS } from '../services/client-messages';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
const mayContact = requireCapability('customer.contact');

const param = (c: Context, name: string) => c.req.param(name) as string;
const actorOf = (c: Context): StaffActor => {
  const { id, email } = c.get('user');
  return { id, email };
};

async function answer(
  c: Context,
  run: () => Promise<object | void>,
  status: 200 | 201 = 200
): Promise<Response> {
  try {
    return c.json({ success: true, ...((await run()) ?? {}) }, status);
  } catch (error) {
    if (error instanceof ClientRequestError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Client request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

async function withBody<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>) => Promise<object | void>,
  status: 200 | 201 = 200
): Promise<Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        details: parsed.error.flatten(),
      },
      400
    );
  return answer(c, () => run(parsed.data), status);
}

const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const accepts = z.enum(['files', 'text', 'both']);
const message = z
  .object({
    subject: required('Write a subject', CLIENT_MESSAGE_LIMITS.subject),
    body: required('Write the e-mail', CLIENT_MESSAGE_LIMITS.body),
    promisedUpdateDate: isoDate.nullish(),
    otherDates: z.array(isoDate).max(50).optional(),
  })
  .nullish();
const reason = required('Give a reason', LIMITS.reason);

const askSchema = z.object({
  items: z
    .array(
      z.object({
        title: z.string().trim().max(LIMITS.title).nullish(),
        text: required('Say what the client should send', LIMITS.text),
        accepts: accepts.default('files'),
        documentRole: z.string().max(50).nullish(),
        part: z.string().trim().max(LIMITS.part).nullish(),
      })
    )
    .min(1)
    .max(10),
  dueDate: isoDate.nullish(),
  officeDeadline: isoDate.nullish(),
  letterId: z.string().uuid().nullish(),
  letterAction: z.enum(REQUEST_KINDS as [LetterActionKind]).nullish(),
  formDocumentId: z.string().uuid().nullish(),
  message,
});
const acceptSchema = z.object({
  note: z.string().trim().max(LIMITS.reason).nullish(),
  makeCurrent: z.boolean().optional(),
});
const closeSchema = z.object({ reason });
const reopenSchema = z.object({
  reason: required('Say what is still missing', LIMITS.text),
  part: z.string().trim().max(LIMITS.part).nullish(),
  accepts: accepts.optional(),
  dueDate: isoDate.nullish(),
  officeDeadline: isoDate.nullish(),
  message,
});
const datesSchema = z.object({
  dueDate: isoDate.nullish(),
  officeDeadline: isoDate.nullish(),
  reason,
});
const settleSchema = z.object({
  what: z.enum(['help', 'more_time']),
  note: required('Say what was agreed', LIMITS.reason),
});

router.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, () => StaffRequests.list(param(c, 'claimId')))
);

router.get(
  '/claims/:claimId/suggested-date',
  validateUuidParams('claimId'),
  mayContact,
  (c) =>
    answer(c, () =>
      StaffRequests.suggestedDate(
        param(c, 'claimId'),
        c.req.query('officeDeadline') || null
      )
    )
);

router.post(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  mayContact,
  (c) =>
    withBody(
      c,
      askSchema,
      (d) => StaffRequests.ask(param(c, 'claimId'), d, actorOf(c)),
      201
    )
);

router.post(
  '/claims/:claimId/form',
  validateUuidParams('claimId'),
  mayContact,
  async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File))
      return c.json({ success: false, error: 'No file provided' }, 400);
    return answer(
      c,
      () => StaffRequests.uploadForm(param(c, 'claimId'), file, actorOf(c)),
      201
    );
  }
);

router.post('/:id/accept', validateUuidParams('id'), mayContact, (c) =>
  withBody(c, acceptSchema, (d) =>
    StaffRequests.accept(param(c, 'id'), d, actorOf(c))
  )
);
router.post(
  '/:id/files/:documentId/remove',
  validateUuidParams('id', 'documentId'),
  mayContact,
  (c) =>
    withBody(c, closeSchema, (d) =>
      StaffRequests.removeFile(
        param(c, 'id'),
        param(c, 'documentId'),
        d,
        actorOf(c)
      )
    )
);
router.post('/:id/close', validateUuidParams('id'), mayContact, (c) =>
  withBody(c, closeSchema, (d) =>
    StaffRequests.close(param(c, 'id'), d, actorOf(c))
  )
);
router.post('/:id/reopen', validateUuidParams('id'), mayContact, (c) =>
  withBody(c, reopenSchema, (d) =>
    StaffRequests.reopen(param(c, 'id'), d, actorOf(c))
  )
);
router.post('/:id/dates', validateUuidParams('id'), mayContact, (c) =>
  withBody(c, datesSchema, (d) =>
    StaffRequests.setDates(param(c, 'id'), d, actorOf(c))
  )
);
router.post('/:id/settle', validateUuidParams('id'), mayContact, (c) =>
  withBody(c, settleSchema, (d) =>
    StaffRequests.settle(param(c, 'id'), d, actorOf(c))
  )
);

export default router;
