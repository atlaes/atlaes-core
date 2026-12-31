/**
 * Pension office calls. Mounted at /api/admin/office-calls.
 *
 *   GET  /queue                          → { today, items }
 *   GET  /claims/:id                     the case on the call screen
 *   GET  /claims/:id/dates               all its dates and the six months
 *   GET  /claims/:id/suggestion?itemKey&reached&contactDate
 *   POST /claims/:id/calls               the result of a call, once per
 *                                        `requestId`
 *   POST /claims/:id/contacts            person and direct line of the case;
 *                                        `letterId` confirms one read from
 *                                        a letter (case managers)
 *
 * The directory, at /api/admin/pension-offices:
 *   GET /?inactive=true   PATCH /:id   POST / (managers)
 *
 * The caller role gets the queue, the suggestion, the result and the
 * directory, and only cases on their list (middleware/caller-routes.ts).
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { CONTACT_CHANNELS } from '../drizzle/schema/client-updates';
import { authMiddleware } from '../middleware/auth';
import {
  denyWithout,
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { OfficeCallsService, logCall } from '../services/office-calls';
import { CLIENT_UPDATE_CHOICES } from '../services/office-calls/client-proposal';
import { CaseContactsService } from '../services/office-calls/contacts';
import { PensionOfficesService } from '../services/office-calls/offices';
import { StaffTaskError } from '../services/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';
import { STAFF_TASK_PRIORITIES, type TaskViewer } from '../utils/staff-tasks';

type Viewer = TaskViewer & { email: string };

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  input: unknown,
  run: (data: z.output<T>, viewer: Viewer) => Promise<object>,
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
    const user = c.get('user');
    const viewer = {
      id: user.id,
      email: user.email,
      role: await staffRoleOf(c),
    };
    return c.json(
      { success: true, ...(await run(parsed.data, viewer)) },
      status
    );
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Office calls request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const body = (c: Context) => c.req.json().catch(() => ({}));
const id = (c: Context) => c.req.param('id') as string;
const nothing = z.object({});
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const short = (max: number) => z.string().trim().max(max).nullish();

const calls = new Hono();
calls.use('*', authMiddleware, requireRole('admin'));

calls.get('/queue', (c) =>
  answer(c, nothing, {}, (_, viewer) => OfficeCallsService.queue(viewer))
);

calls.get('/claims/:id', validateUuidParams('id'), (c) =>
  answer(c, nothing, {}, async (_, viewer) => ({
    case: await OfficeCallsService.open(id(c), viewer),
  }))
);

calls.get('/claims/:id/dates', validateUuidParams('id'), (c) =>
  answer(c, nothing, {}, () => OfficeCallsService.dates(id(c)))
);

const suggestionSchema = z.object({
  itemKey: z.string().max(120).optional(),
  reached: z.enum(['true', 'false']).transform((v) => v === 'true'),
  contactDate: isoDate,
});
calls.get('/claims/:id/suggestion', validateUuidParams('id'), (c) =>
  answer(c, suggestionSchema, c.req.query(), async (q, viewer) => ({
    suggestion: await OfficeCallsService.suggestion(
      id(c),
      { ...q, itemKey: q.itemKey ?? null },
      viewer
    ),
  }))
);

const caseContact = z.object({
  name: short(200),
  directLine: short(60),
  extension: short(20),
});
const callSchema = z.object({
  requestId: z.string().uuid(),
  itemKey: z.string().max(120).nullable(),
  contactDate: isoDate,
  channel: z.enum(CONTACT_CHANNELS),
  reached: z.boolean(),
  personReached: short(200),
  outcome: z.string().trim().min(1, 'Write down what happened').max(5000),
  clientNote: short(2000),
  uncertain: z.boolean().optional(),
  newOffice: short(255),
  correctsContactId: z.string().uuid().nullish(),
  caseContact: caseContact.nullish(),
  next: z
    .object({
      dueDate: isoDate,
      time: short(5),
      agreed: z.boolean().optional(),
      reason: short(2000),
    })
    .nullish(),
  noNextStep: z.boolean().optional(),
  clientUpdate: z.enum(CLIENT_UPDATE_CHOICES).nullish(),
  askForLetter: z.boolean().optional(),
  clientTask: z
    .object({
      reason: z.string().trim().min(1).max(200),
      dueDate: isoDate,
      priority: z.enum(STAFF_TASK_PRIORITIES).optional(),
    })
    .nullish(),
});
calls.post('/claims/:id/calls', validateUuidParams('id'), async (c) =>
  answer(
    c,
    callSchema,
    await body(c),
    async (input, viewer) => ({ call: await logCall(id(c), input, viewer) }),
    201
  )
);

const contactSchema = caseContact.extend({
  eventDate: isoDate.optional(),
  letterId: z.string().uuid().optional(),
});
calls.post('/claims/:id/contacts', validateUuidParams('id'), async (c) =>
  answer(c, contactSchema, await body(c), async (input, viewer) => ({
    contacts: await CaseContactsService.add(id(c), input, viewer.id),
  }))
);

export const pensionOfficesAdmin = new Hono();
pensionOfficesAdmin.use('*', authMiddleware, requireRole('admin'));

pensionOfficesAdmin.get('/', (c) =>
  answer(c, nothing, {}, async () => ({
    offices: await PensionOfficesService.list({
      inactive: c.req.query('inactive') === 'true',
    }),
  }))
);

const details = z.object({
  hotline: short(60),
  phoneHours: short(500),
  notes: short(5000),
  verified: z.boolean().optional(),
});
const officeSchema = details.extend({
  name: z.string().trim().min(1).max(255).optional(),
  active: z.boolean().optional(),
});
pensionOfficesAdmin.patch(
  '/:id',
  validateUuidParams('id'),
  requireCapability('offices.edit'),
  async (c) => {
    const input = await body(c);
    // Names and whether an office is used: with the other settings.
    if (input?.name !== undefined || input?.active !== undefined) {
      const denied = await denyWithout(c, 'settings.edit');
      if (denied) return denied;
    }
    return answer(c, officeSchema, input, async (data, viewer) => ({
      office: await PensionOfficesService.update(id(c), data, viewer.id),
    }));
  }
);

pensionOfficesAdmin.post('/', requireCapability('settings.edit'), async (c) =>
  answer(
    c,
    details.extend({ name: z.string().trim().min(1).max(255) }),
    await body(c),
    async (data, viewer) => ({
      office: await PensionOfficesService.create(data, viewer.id),
    }),
    201
  )
);

export default calls;
