/**
 * The V0800/V0805 questionnaire (services/child-raising). Two routers:
 *
 * /api/admin/child-raising/claims/:claimId, closed to the caller role:
 *   GET  /                    StaffView
 *   POST /start               { message, dueDate?, officeDeadline?, letterId?, mail? }
 *   POST /correct             { change, revision, channel, note }
 *   POST /send-back           { message, items, dueDate?, mail? }
 *   POST /link-file           { childKey, kind, documentId }
 *   POST /german              { text, german }
 *   POST /accept              { note?, untranslatedOk? }
 *   POST /withdraw-acceptance { reason }
 *   GET  /files/:id           { url }
 *
 * /api/account/child-raising/:requestId, the client's own request only:
 *   GET  /                    ClientView
 *   POST /answers             { change, revision }
 *   POST /evidence            multipart: file, childKey, kind
 *   POST /evidence/:id/remove
 *   POST /prepare
 *   POST /confirm             { forms: [id] }
 *   POST /no-signature        { form, explanation }
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import * as Client from '../services/child-raising/client';
import type { Change } from '../services/child-raising/engine';
import * as Staff from '../services/child-raising/staff';
import { CLIENT_MESSAGE_LIMITS } from '../services/client-messages';
import { ClientRequestError, LIMITS } from '../services/client-requests';
import { StaffTaskError } from '../services/staff-tasks';
import { logger } from '../utils/logger';

async function reply(
  c: Context,
  run: () => Promise<object | void>
): Promise<Response> {
  try {
    return c.json({ success: true, ...((await run()) ?? {}) });
  } catch (error) {
    if (error instanceof ClientRequestError || error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    // The text of a query error can carry the values: only its kind.
    logger.error('Child-raising questionnaire failed', {
      name: error instanceof Error ? error.name : 'unknown',
      code: (error as { code?: unknown })?.code,
    });
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>) => Promise<object | void>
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
  return reply(c, () => run(parsed.data));
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const none = z.object({});
const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const date = z.string().max(10).nullish();
const mail = z
  .object({
    subject: required('Write a subject', CLIENT_MESSAGE_LIMITS.subject),
    body: required('Write the e-mail', CLIENT_MESSAGE_LIMITS.body),
  })
  .nullish();
const message = required('Write what the client should know', LIMITS.text);

/** What a value may be is checked by the engine, question by question. */
const change = z.union([
  z.object({ section: z.string().max(60), values: z.record(z.unknown()) }),
  z.object({ addChild: z.literal(true) }),
  z.object({ removeChild: z.string().max(20) }),
  z.object({ evidence: z.string().max(60), note: z.string().max(1500) }),
]);
const revision = z.number().int().positive();

// ------------------------------------------------------------------- staff

const admin = new Hono();
admin.use('*', authMiddleware, requireRole('admin'));
const claim = validateUuidParams('claimId');
const may = requireCapability('customer.contact');
const actorOf = (c: Context): Staff.Actor => {
  const { id, email } = c.get('user');
  return { id, email };
};
const AT = '/claims/:claimId';

/** Every change answers with the card as it is then. */
const staffRoute = <T extends z.ZodTypeAny>(
  path: string,
  schema: T,
  run: (
    claimId: string,
    data: z.output<T>,
    actor: Staff.Actor
  ) => Promise<object | void>
) =>
  admin.post(`${AT}/${path}`, claim, may, (c) =>
    answer(c, schema, async (data) => {
      const claimId = param(c, 'claimId');
      const done = await run(claimId, data, actorOf(c));
      return { ...(done ?? {}), view: await Staff.view(claimId) };
    })
  );

admin.get(AT, claim, may, (c) =>
  reply(c, async () => ({ view: await Staff.view(param(c, 'claimId')) }))
);
staffRoute(
  'start',
  z.object({
    message,
    dueDate: date,
    officeDeadline: date,
    letterId: z.string().uuid().nullish(),
    mail,
  }),
  Staff.start
);
staffRoute(
  'correct',
  z.object({
    change,
    revision,
    channel: z.enum(['phone', 'email', 'review'], {
      errorMap: () => ({ message: 'Choose where the correction came from' }),
    }),
    note: required('Write who said what, and when', LIMITS.reason),
  }),
  (claimId, data, actor) =>
    Staff.correct(claimId, { ...data, change: data.change as Change }, actor)
);
staffRoute(
  'send-back',
  z.object({
    message,
    items: z
      .array(
        z.object({
          section: z.string().max(60),
          field: z.string().max(60).nullable(),
          message: required('Write what is needed', LIMITS.reason),
        })
      )
      .max(50),
    dueDate: date,
    mail,
  }),
  Staff.sendBack
);
staffRoute(
  'link-file',
  z.object({
    childKey: z.string().max(20),
    kind: z.string().max(30),
    documentId: z.string().uuid('Choose the file'),
  }),
  Staff.linkFile
);
staffRoute(
  'german',
  z.object({ text: z.string().min(1).max(1500), german: z.string().max(1500) }),
  Staff.translate
);
staffRoute(
  'accept',
  z.object({
    note: z.string().trim().max(LIMITS.reason).nullish(),
    untranslatedOk: z.boolean().default(false),
  }),
  (claimId, { note, untranslatedOk }, actor) =>
    Staff.accept(claimId, { note: note || null, untranslatedOk }, actor)
);
staffRoute(
  'withdraw-acceptance',
  z.object({ reason: required('Write why', LIMITS.reason) }),
  (claimId, { reason }, actor) =>
    Staff.withdrawAcceptance(claimId, reason, actor)
);
admin.get(`${AT}/files/:id`, validateUuidParams('claimId', 'id'), may, (c) =>
  reply(c, () => Staff.fileUrl(param(c, 'claimId'), param(c, 'id'), actorOf(c)))
);

// ------------------------------------------------------------------ client

export const accountChildRaising = new Hono();
accountChildRaising.use('*', authMiddleware);
const request = validateUuidParams('requestId');
const userOf = (c: Context): string => c.get('user').id;

const clientRoute = <T extends z.ZodTypeAny>(
  path: string,
  schema: T,
  run: (
    userId: string,
    requestId: string,
    data: z.output<T>
  ) => Promise<Client.ClientView>
) =>
  accountChildRaising.post(`/:requestId/${path}`, request, (c) =>
    answer(c, schema, async (data) => ({
      questionnaire: await run(userOf(c), param(c, 'requestId'), data),
    }))
  );

accountChildRaising.get('/:requestId', request, (c) =>
  reply(c, async () => ({
    questionnaire: await Client.view(userOf(c), param(c, 'requestId')),
  }))
);
clientRoute('answers', z.object({ change, revision }), (u, id, d) =>
  Client.save(u, id, d.change as Change, d.revision)
);
clientRoute('prepare', none, (u, id) => Client.prepare(u, id));
clientRoute(
  'confirm',
  z.object({
    forms: z
      .array(z.string().uuid(), {
        required_error: 'Please confirm every form.',
      })
      .max(20),
  }),
  (u, id, { forms }) => Client.confirm(u, id, forms)
);
clientRoute(
  'no-signature',
  z.object({
    form: z.string().uuid(),
    explanation: required('Please explain briefly', LIMITS.reason),
  }),
  (u, id, d) => Client.parentUnavailable(u, id, d.form, d.explanation)
);
accountChildRaising.post(
  '/:requestId/evidence/:id/remove',
  validateUuidParams('requestId', 'id'),
  (c) =>
    reply(c, async () => ({
      questionnaire: await Client.removeFile(
        userOf(c),
        param(c, 'requestId'),
        param(c, 'id')
      ),
    }))
);
accountChildRaising.post('/:requestId/evidence', request, (c) =>
  reply(c, async () => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File))
      throw new ClientRequestError('No file provided');
    const { ClientUpdatesService } = await import('../services/client-updates');
    const invalid = ClientUpdatesService.validateUpload(file);
    if (invalid) throw new ClientRequestError(invalid);
    return {
      questionnaire: await Client.uploadEvidence(
        userOf(c),
        param(c, 'requestId'),
        {
          childKey: String(form!.get('childKey') ?? ''),
          kind: String(form!.get('kind') ?? ''),
        },
        file
      ),
    };
  })
);

export default admin;
