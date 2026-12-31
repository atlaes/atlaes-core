/**
 * Kontenklärung (services/clarifications). Two routers:
 *
 * /api/admin/clarifications/claims/:claimId, closed to the caller role. What
 * the client is asked needs the right to contact clients:
 *   GET    /                    the Kontenklärung as staff see it
 *   POST   /start               { actionId }
 *   POST   /proposal            { scope, periods }: the periods between them
 *   PUT    /record              the periods as they stand in the letter
 *   POST   /excerpt             { pages } of the letter, or a file
 *   POST   /send                { checked, dueDate?, officeDeadline?, mail? }
 *   PUT    /intervals/:itemId, /periods/:itemId, /questions: an answer the
 *          client gave on the phone or by e-mail, with { via, note }
 *   POST   /files, DELETE /files/:fileId
 *   POST   /answered            { note }: complete without the account
 *   POST   /review/:itemId      { version, germanText, evidenceIds }
 *   POST   /return              ask again for single items
 *   POST   /approve             the German reply, ready to forward
 *   POST   /cancel              { reason }
 *   POST   /decision            { letterId, email, checked, note?, mail? }:
 *          the Feststellungsbescheid ends the Kontenklärung only
 *   POST   /discrepancies/:itemId   { note }: the client's message is settled
 *   GET    /documents/:documentId   { url }
 *
 * /api/account/clarification/:requestId, the client's own only:
 *   GET /, PUT /intervals/:itemId, /periods/:itemId, /questions,
 *   POST /files, DELETE /files/:fileId, POST /form, POST /submit
 * /api/account/clarification/results: GET, POST /:itemId/discrepancy { text }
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
import { QUESTION_KEYS } from '../services/clarifications/a0111';
import * as Answers from '../services/clarifications/answers';
import {
  ACTIVITY_KINDS,
  DECISION_CHECKS,
  LIMITS,
  REVIEW_CHECKS,
  type DecisionCheck,
  type ReviewCheck,
} from '../services/clarifications/rules';
import * as Decision from '../services/clarifications/decision';
import * as Staff from '../services/clarifications/staff';
import * as Submit from '../services/clarifications/submit';
import { CLIENT_MESSAGE_LIMITS } from '../services/client-messages';
import { ClientRequestError } from '../services/client-requests';
import { StaffTaskError } from '../services/staff-tasks';
import { logger } from '../utils/logger';

async function run(c: Context, work: () => Promise<object>): Promise<Response> {
  try {
    return c.json({ success: true, ...(await work()) });
  } catch (error) {
    if (error instanceof ClientRequestError || error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    // The text of a query error can carry the values: only its kind.
    logger.error('Kontenklärung failed', {
      name: error instanceof Error ? error.name : 'unknown',
      code: (error as { code?: unknown })?.code,
    });
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  work: (data: z.output<T>) => Promise<object>
): Promise<Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  return parsed.success
    ? run(c, () => work(parsed.data))
    : c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? 'Validation failed',
        },
        400
      );
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const required = (message: string, max: number) =>
  z
    .string({ required_error: message, invalid_type_error: message })
    .trim()
    .min(1, message)
    .max(max);
const optional = (max: number) => z.string().trim().max(max).nullish();
const version = z.number().int().min(0);

const intervalSchema = z.object({
  version,
  activities: z
    .array(
      z.object({
        id: z.string().uuid(),
        kind: z.enum(ACTIVITY_KINDS),
        from: z.string().max(10),
        to: z.string().max(10).nullable(),
        approximate: z.boolean(),
        country: z.string().max(2),
        institution: optional(LIMITS.institution).transform((v) => v ?? null),
        address: optional(LIMITS.address).transform((v) => v ?? null),
        notes: optional(LIMITS.notes).transform((v) => v ?? null),
      })
    )
    .max(LIMITS.activities),
  explanation: optional(LIMITS.text).transform((v) => v ?? null),
  noEvidence: z.boolean(),
});
const periodSchema = z.object({
  version,
  answer: z.enum(['confirmed', 'corrected', 'unsure']),
  correctedFrom: optional(10).transform((v) => v ?? null),
  correctedTo: optional(10).transform((v) => v ?? null),
  comment: optional(LIMITS.notes).transform((v) => v ?? null),
});
const questionsSchema = z.object({
  version,
  answers: z
    .object(
      Object.fromEntries(
        QUESTION_KEYS.map((k) => [
          k,
          z
            .object({
              answer: z.enum(['yes', 'no', 'unknown']),
              details: optional(LIMITS.notes).transform((v) => v || null),
            })
            .optional(),
        ])
      )
    )
    .strict(),
});
const told = {
  via: z.enum(['phone', 'email', 'correction'], {
    errorMap: () => ({ message: 'Say how the client told you' }),
  }),
  note: required('Add a note: who said it, and when', LIMITS.text),
};
const mail = z
  .object({
    subject: required('Write a subject', CLIENT_MESSAGE_LIMITS.subject),
    body: required('Write the e-mail', CLIENT_MESSAGE_LIMITS.body),
  })
  .nullish();
const checked = z.array(
  z.enum(Object.keys(REVIEW_CHECKS) as [ReviewCheck, ...ReviewCheck[]])
);
const dates = { dueDate: isoDate.nullish(), officeDeadline: isoDate.nullish() };
const span = { from: isoDate, to: isoDate };
const page = z.number().int().min(1).max(500).nullish();
const id = z.string().uuid().optional();
const recordSchema = z.object({
  scope: z.enum(['gaps', 'full_history']),
  useA0111: z.boolean(),
  periods: z
    .array(z.object({ ...span, id, page, label: optional(200) }))
    .max(LIMITS.items),
  intervals: z
    .array(
      z.object({
        ...span,
        id,
        page,
        question: optional(LIMITS.notes),
        evidenceRequest: optional(LIMITS.notes),
      })
    )
    .max(LIMITS.items),
});

/** The one file of a form, with its fields. */
async function formOf(c: Context) {
  const body = await c.req.parseBody().catch(() => ({}) as never);
  const file = body.file;
  if (!(file instanceof File))
    throw new ClientRequestError('Choose a file first');
  if (file.size > 10 * 1024 * 1024)
    throw new ClientRequestError('The file is larger than 10 MB');
  const text = (name: string) => {
    const v = body[name];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  return {
    file: { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
    text,
  };
}
const uuid = (value: string | null, message: string): string => {
  const parsed = z.string().uuid().safeParse(value);
  if (!parsed.success) throw new ClientRequestError(message);
  return parsed.data;
};

// ------------------------------------------------------------------ staff

const admin = new Hono();
admin.use('*', authMiddleware, requireRole('admin'));
const actorOf = async (c: Context): Promise<Staff.Actor> => {
  const { id: userId, email } = c.get('user');
  return { id: userId, email, role: await staffRoleOf(c) };
};
const base = '/claims/:claimId';
const claim = validateUuidParams('claimId');
const item = validateUuidParams('claimId', 'itemId');
const contact = requireCapability('customer.contact');
const claimId = (c: Context) => param(c, 'claimId');
/** Every change answers with the Kontenklärung as it is now. */
const now = async (c: Context, more: object = {}) => ({
  ...more,
  state: {
    ...(await Staff.state(claimId(c), await actorOf(c))),
    ...(await Decision.forStaff(claimId(c))),
  },
});
const staffWho = (
  c: Context,
  data: { via: Answers.Via; note: string }
): Answers.Who => ({
  actorId: c.get('user').id,
  via: data.via,
  note: data.note,
});

admin.get(base, claim, (c) => run(c, () => now(c)));
admin.post(`${base}/start`, claim, (c) =>
  answer(c, z.object({ actionId: z.string().uuid() }), async (data) => {
    await Staff.start(claimId(c), data.actionId, await actorOf(c));
    return now(c);
  })
);
admin.post(`${base}/proposal`, claim, (c) =>
  answer(
    c,
    z.object({
      scope: z.enum(['gaps', 'full_history']),
      periods: z.array(z.object(span)).max(LIMITS.items),
    }),
    async (data) => ({
      intervals: await Staff.proposal(claimId(c), data.scope, data.periods),
    })
  )
);
admin.put(`${base}/record`, claim, (c) =>
  answer(c, recordSchema, async (data) => {
    await Staff.saveRecord(claimId(c), data, await actorOf(c));
    return now(c);
  })
);
admin.post(`${base}/excerpt`, claim, (c) => {
  if (c.req.header('content-type')?.includes('multipart/'))
    return run(c, async () => {
      const { file } = await formOf(c);
      await Staff.setExcerpt(claimId(c), { file }, await actorOf(c));
      return now(c);
    });
  const pages = z
    .array(z.number().int().min(1).max(500), {
      errorMap: () => ({ message: 'Enter the pages, for example 2, 3' }),
    })
    .min(1)
    .max(50);
  return answer(c, z.object({ pages }), async (data) => {
    await Staff.setExcerpt(claimId(c), data, await actorOf(c));
    return now(c);
  });
});
admin.post(`${base}/send`, claim, contact, (c) =>
  answer(c, z.object({ checked, ...dates, mail }), async (data) =>
    now(c, await Staff.send(claimId(c), data, await actorOf(c)))
  )
);
admin.put(`${base}/intervals/:itemId`, item, contact, (c) =>
  answer(c, intervalSchema.extend(told), async (data) => {
    await gpr(c);
    await Answers.saveInterval(
      claimId(c),
      param(c, 'itemId'),
      data,
      staffWho(c, data)
    );
    return now(c);
  })
);
admin.put(`${base}/periods/:itemId`, item, contact, (c) =>
  answer(c, periodSchema.extend(told), async (data) => {
    await gpr(c);
    await Answers.savePeriod(
      claimId(c),
      param(c, 'itemId'),
      data,
      staffWho(c, data)
    );
    return now(c);
  })
);
admin.put(`${base}/questions`, claim, contact, (c) =>
  answer(c, questionsSchema.extend(told), async (data) => {
    await gpr(c);
    await Answers.saveQuestions(claimId(c), data, staffWho(c, data));
    return now(c);
  })
);
const gpr = (c: Context) => Staff.gprClaim(claimId(c));
admin.post(`${base}/files`, claim, contact, (c) =>
  run(c, async () => {
    const { file, text } = await formOf(c);
    const row = await gpr(c);
    const who = z.object(told).safeParse({
      via: text('via'),
      note: text('note'),
    });
    if (!who.success) throw new ClientRequestError(who.error.issues[0].message);
    const activity = text('activityId');
    await Answers.addFile(
      { id: row.id, userId: row.userId! },
      uuid(text('intervalId'), 'Choose the period the file belongs to'),
      activity ? uuid(activity, 'Choose an entry of this period') : null,
      file,
      staffWho(c, who.data)
    );
    return now(c);
  })
);
admin.delete(
  `${base}/files/:fileId`,
  validateUuidParams('claimId', 'fileId'),
  contact,
  (c) =>
    answer(c, z.object(told), async (data) => {
      await Answers.removeFile(
        claimId(c),
        param(c, 'fileId'),
        staffWho(c, data)
      );
      return now(c);
    })
);
admin.post(`${base}/answered`, claim, contact, (c) =>
  answer(
    c,
    z.object({ note: told.note, checked: checked.optional(), ...dates }),
    async (data) => {
      await Staff.answeredByStaff(claimId(c), data, await actorOf(c));
      return now(c);
    }
  )
);
admin.post(`${base}/review/:itemId`, item, (c) =>
  answer(
    c,
    z.object({
      version,
      germanText: required('Write the German text', LIMITS.german),
      evidenceIds: z.array(z.string().uuid()).max(LIMITS.files),
    }),
    async (data) => {
      await Staff.reviewItem(
        claimId(c),
        param(c, 'itemId'),
        data,
        await actorOf(c)
      );
      return now(c);
    }
  )
);
admin.post(`${base}/return`, claim, contact, (c) =>
  answer(
    c,
    z.object({
      items: z
        .array(
          z.object({
            id: z.string().uuid(),
            reason: required('Write what is missing', LIMITS.notes),
            evidenceOnly: z.boolean().optional(),
          })
        )
        .max(LIMITS.items * 2),
      questionsReason: optional(LIMITS.notes),
      sign: z.boolean().optional(),
      ...dates,
      mail,
    }),
    async (data) =>
      now(c, await Staff.askAgain(claimId(c), data, await actorOf(c)))
  )
);
admin.post(`${base}/approve`, claim, (c) =>
  run(c, async () => now(c, await Staff.approve(claimId(c), await actorOf(c))))
);
admin.post(`${base}/cancel`, claim, (c) =>
  answer(
    c,
    z.object({ reason: required('Write why it ends', LIMITS.notes) }),
    async ({ reason }) => {
      await Staff.cancel(claimId(c), reason, await actorOf(c));
      return now(c);
    }
  )
);
admin.post(`${base}/decision`, claim, contact, (c) =>
  answer(
    c,
    z.object({
      letterId: z.string().uuid(),
      email: z.string().trim().min(1).max(320),
      checked: z.array(
        z.enum(
          Object.keys(DECISION_CHECKS) as [DecisionCheck, ...DecisionCheck[]]
        )
      ),
      note: optional(LIMITS.text),
      mail,
    }),
    async (data) => {
      const sent = await Decision.closeWithDecision(
        claimId(c),
        data,
        await actorOf(c)
      );
      return now(c, sent);
    }
  )
);
admin.post(`${base}/discrepancies/:itemId`, item, contact, (c) =>
  answer(
    c,
    z.object({ note: required('Write what you did', LIMITS.text) }),
    async (data) => {
      await Decision.settleDiscrepancy(
        claimId(c),
        param(c, 'itemId'),
        data.note,
        await actorOf(c)
      );
      return now(c);
    }
  )
);
admin.get(
  `${base}/documents/:documentId`,
  validateUuidParams('claimId', 'documentId'),
  (c) =>
    run(c, async () =>
      Staff.fileUrl(claimId(c), param(c, 'documentId'), await actorOf(c))
    )
);

// ----------------------------------------------------------------- client

export const accountClarification = new Hono();
accountClarification.use('*', authMiddleware);
const own = validateUuidParams('requestId');
const ownItem = validateUuidParams('requestId', 'itemId');
const userId = (c: Context) => c.get('user').id as string;
const requestId = (c: Context) => param(c, 'requestId');
const me = (c: Context) => Submit.clientOf(userId(c), requestId(c));
const mine = async (c: Context, more: object = {}) => ({
  ...more,
  clarification: await Submit.clientView(userId(c), requestId(c)),
});

// Before '/:requestId'.
const results = async (c: Context) => ({
  results: await Decision.resultsOf(userId(c)),
});
accountClarification.get('/results', (c) => run(c, () => results(c)));
accountClarification.post(
  '/results/:itemId/discrepancy',
  validateUuidParams('itemId'),
  (c) =>
    answer(
      c,
      z.object({
        text: required('Tell us what does not look right', LIMITS.text),
      }),
      async (data) => {
        await Decision.tellDiscrepancy(
          userId(c),
          param(c, 'itemId'),
          data.text
        );
        return results(c);
      }
    )
);
accountClarification.get('/:requestId', own, (c) => run(c, () => mine(c)));
accountClarification.put('/:requestId/intervals/:itemId', ownItem, (c) =>
  answer(c, intervalSchema, async (data) => {
    const { claim: row, who } = await me(c);
    await Answers.saveInterval(row.id, param(c, 'itemId'), data, who);
    return mine(c);
  })
);
accountClarification.put('/:requestId/periods/:itemId', ownItem, (c) =>
  answer(c, periodSchema, async (data) => {
    const { claim: row, who } = await me(c);
    await Answers.savePeriod(row.id, param(c, 'itemId'), data, who);
    return mine(c);
  })
);
accountClarification.put('/:requestId/questions', own, (c) =>
  answer(c, questionsSchema, async (data) => {
    const { claim: row, who } = await me(c);
    await Answers.saveQuestions(row.id, data, who);
    return mine(c);
  })
);
accountClarification.post('/:requestId/files', own, (c) =>
  run(c, async () => {
    const { claim: row, who } = await me(c);
    const { file, text } = await formOf(c);
    const activity = text('activityId');
    await Answers.addFile(
      row,
      uuid(text('intervalId'), 'Period not found'),
      activity ? uuid(activity, 'Entry not found') : null,
      file,
      who
    );
    return mine(c);
  })
);
accountClarification.delete(
  '/:requestId/files/:fileId',
  validateUuidParams('requestId', 'fileId'),
  (c) =>
    run(c, async () => {
      const { claim: row, who } = await me(c);
      await Answers.removeFile(row.id, param(c, 'fileId'), who);
      return mine(c);
    })
);
accountClarification.post('/:requestId/form', own, (c) =>
  run(c, async () => ({
    form: await Submit.prepareForm(userId(c), requestId(c)),
  }))
);
accountClarification.post('/:requestId/submit', own, (c) =>
  answer(
    c,
    z.object({
      confirmedFlags: z.array(z.string().max(300)).max(500).default([]),
      form: z
        .object({ id: z.string().uuid(), confirmed: z.boolean() })
        .nullish(),
    }),
    async (data) => {
      const { sent, flags } = await Submit.submit(
        userId(c),
        requestId(c),
        data
      );
      return mine(c, { sent, flags });
    }
  )
);

export default admin;
