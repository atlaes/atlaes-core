/**
 * "Sign again" (services/document-signing). Two routers:
 *
 * /api/admin/document-signing, closed to the caller role:
 *   GET  /claims/:claimId                     SigningState
 *   POST /claims/:claimId/ask                 { message, dueDate?, mail? }
 *   POST /claims/:claimId/scan                { paper, documentId, note, opened }
 *   GET  /claims/:claimId/versions/:id/file   { url }
 *   GET  /changed-after-signing               { claims }, before versions
 *   POST /claims/:claimId/checked             { note }: off that list
 *
 * /api/account/signing, the client's own requests only:
 *   GET  /:requestId                          ClientSigning
 *   POST /:requestId/confirm                  { documents: [id] }
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { CLIENT_MESSAGE_LIMITS } from '../services/client-messages';
import { ClientRequestError, LIMITS } from '../services/client-requests';
import * as Signing from '../services/document-signing';
import {
  changedAfterSigning,
  markChecked,
} from '../services/document-signing/changed-before';
import {
  SCAN_NEEDS,
  SIGNABLE_PAPERS,
} from '../services/document-signing/rules';
import { StaffTaskError } from '../services/staff-tasks';
import { logger } from '../utils/logger';

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>) => Promise<object>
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
    return c.json({ success: true, ...(await run(parsed.data)) });
  } catch (error) {
    if (error instanceof ClientRequestError || error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    const message = error instanceof Error ? error.message : '';
    if (/^Invalid (review|change): /.test(message))
      return c.json(
        { success: false, error: message.replace(/^Invalid \w+: /, '') },
        409
      );
    // The text of a query error can carry the values: only its kind.
    logger.error('Signing again failed', {
      name: error instanceof Error ? error.name : 'unknown',
      code: (error as { code?: unknown })?.code,
    });
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const none = z.object({});
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);

const askSchema = z.object({
  message: required('Write what the client should know', LIMITS.text),
  dueDate: isoDate.nullish(),
  mail: z
    .object({
      subject: required('Write a subject', CLIENT_MESSAGE_LIMITS.subject),
      body: required('Write the e-mail', CLIENT_MESSAGE_LIMITS.body),
    })
    .nullish(),
});
const scanSchema = z.object({
  paper: z.enum(SIGNABLE_PAPERS),
  documentId: z
    .string({ required_error: 'Choose the signed document' })
    .uuid('Choose the signed document'),
  note: required(SCAN_NEEDS, 2000),
  opened: z.literal(true, { errorMap: () => ({ message: SCAN_NEEDS }) }),
});

const admin = new Hono();
admin.use('*', authMiddleware, requireRole('admin'));

const actorOf = async (c: Context): Promise<Signing.SigningActor> => {
  const { id, email } = c.get('user');
  return { id, email, role: await staffRoleOf(c) };
};
const claim = validateUuidParams('claimId');

admin.get('/claims/:claimId', claim, (c) =>
  answer(c, none, async () => ({
    signing: await Signing.state(param(c, 'claimId'), await actorOf(c)),
  }))
);
admin.post(
  '/claims/:claimId/ask',
  claim,
  requireCapability('customer.contact'),
  (c) =>
    answer(c, askSchema, async (data) =>
      Signing.ask(param(c, 'claimId'), data, await actorOf(c))
    )
);
admin.post(
  '/claims/:claimId/scan',
  claim,
  requireCapability('client_identity.correct'),
  (c) =>
    answer(c, scanSchema, async (data) => {
      const actor = await actorOf(c);
      await Signing.confirmScan(param(c, 'claimId'), data, actor);
      return { signing: await Signing.state(param(c, 'claimId'), actor) };
    })
);
admin.get(
  '/claims/:claimId/versions/:id/file',
  validateUuidParams('claimId', 'id'),
  (c) =>
    answer(c, none, () =>
      Signing.fileUrl(param(c, 'claimId'), param(c, 'id'), c.get('user').id)
    )
);

admin.get('/changed-after-signing', (c) =>
  answer(c, none, async () => ({ claims: await changedAfterSigning() }))
);
admin.post(
  '/claims/:claimId/checked',
  claim,
  requireCapability('client_identity.correct'),
  (c) =>
    answer(
      c,
      z.object({ note: required('Write what you checked', 2000) }),
      async ({ note }) => {
        await markChecked(param(c, 'claimId'), note, c.get('user').id);
        return {};
      }
    )
);

export const accountSigning = new Hono();
accountSigning.use('*', authMiddleware);
const request = validateUuidParams('requestId');

const CONFIRM_EVERY = 'Please confirm every document.';
const every = {
  required_error: CONFIRM_EVERY,
  invalid_type_error: CONFIRM_EVERY,
};
const confirmSchema = z.object(
  {
    documents: z
      .array(z.string(every).uuid(CONFIRM_EVERY), every)
      .min(1, CONFIRM_EVERY)
      .max(10, CONFIRM_EVERY),
  },
  every
);

accountSigning.get('/:requestId', request, (c) =>
  answer(c, none, async () => ({
    signing: await Signing.signingFor(c.get('user').id, param(c, 'requestId')),
  }))
);
accountSigning.post('/:requestId/confirm', request, (c) =>
  answer(c, confirmSchema, async ({ documents }) => ({
    signing: await Signing.confirm(
      c.get('user').id,
      param(c, 'requestId'),
      documents
    ),
  }))
);

export default admin;
