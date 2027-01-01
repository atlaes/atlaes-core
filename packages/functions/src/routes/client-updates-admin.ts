/**
 * Admin side of the client-update engine: case fields, warnings, contact
 * log CRUD, draft tasks (pick template part, fill placeholders, send),
 * office actions, decision/funds events and a manual daily run.
 * Mounted at /api/admin/client-updates; auth + admin like routes/admin.ts.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { adminMiddleware } from '../middleware/admin';
import {
  denyCaller,
  requireCapability,
  staffRoleOf,
} from '../middleware/roles';
import {
  callerActionInput,
  callerActionProblem,
  callerContactProblem,
} from '../middleware/caller-routes';
import { can } from '../utils/staff-roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ClientUpdatesService } from '../services/client-updates';
import {
  DRAFT_CHANGED,
  historyOf,
} from '../services/client-updates/draft-version';
import { PayoutFlowService } from '../services/payout-flow';
import { REVIEWER_ROLES } from '../services/client-updates/senior-review';
import { StaffTaskError } from '../services/staff-tasks';
import { ContactTakeover } from '../services/client-updates/takeover';
import { readinessGated } from '../services/payout-flow/readiness';
import {
  CLIENT_MESSAGE_LIMITS,
  ClientMessagesService,
} from '../services/client-messages';
import {
  CLIENT_UPDATE_TEMPLATES,
  CONTACT_CHANNELS,
  CONTACT_TYPES,
  INFO_REQUEST_SOURCES,
  M4_STATUS_PARAGRAPHS,
  OFFICE_ACTION_TYPES,
} from '../drizzle/schema/client-updates';

const router = new Hono();

router.use('*', authMiddleware, adminMiddleware);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const stringMap = z.record(z.string(), z.string().nullable());

function actorOf(c: any) {
  const user = c.get('user');
  return { id: user.id as string, email: user.email as string };
}

function fail(c: any, error: unknown, label: string) {
  if (error instanceof StaffTaskError)
    return c.json(
      { success: false, error: error.message, code: error.code },
      error.status
    );
  const message = error instanceof Error ? error.message : 'Request failed';
  if (/not found/i.test(message) || /^No application/.test(message)) {
    return c.json({ success: false, error: message }, 404);
  }
  if (/changed in the meantime/.test(message)) {
    return c.json({ success: false, error: message }, 409);
  }
  if (/needs|not open|Not an|Invalid|Rescheduling/.test(message)) {
    return c.json({ success: false, error: message }, 400);
  }
  logger.error(`${label} error:`, toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
}

/** Zod parse with a 400 on failure; avoids zValidator after validateUuidParams. */
async function parseJson<T extends z.ZodTypeAny>(
  c: any,
  schema: T
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: Response }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      res: c.json(
        {
          success: false,
          error: 'Validation failed',
          details: parsed.error.flatten(),
        },
        400
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Warnings and tasks (dashboard)
// ---------------------------------------------------------------------------

/** GET /warnings → [{ claimId, claimant, kind, since, detail }] */
router.get('/warnings', async (c) => {
  try {
    const warnings = await ClientUpdatesService.listWarnings();
    return c.json({ success: true, warnings });
  } catch (error) {
    return fail(c, error, 'Client-update warnings');
  }
});

/** GET /tasks?status=open&claimId=&assignedTo= */
router.get('/tasks', async (c) => {
  try {
    const tasks = await ClientUpdatesService.listTasks({
      status: c.req.query('status') || undefined,
      claimId: c.req.query('claimId') || undefined,
      assignedTo: c.req.query('assignedTo') || undefined,
    });
    return c.json({ success: true, tasks });
  } catch (error) {
    return fail(c, error, 'Client-update tasks');
  }
});

router.get('/tasks/:taskId', validateUuidParams('taskId'), async (c) => {
  try {
    const task = await ClientUpdatesService.getTask(c.req.param('taskId'));
    if (!task) return c.json({ success: false, error: 'Task not found' }, 404);
    return c.json({ success: true, task });
  } catch (error) {
    return fail(c, error, 'Client-update task');
  }
});

const draftPatchSchema = z.object({
  templateKey: z.enum(CLIENT_UPDATE_TEMPLATES).optional(),
  replaceEdits: z.boolean().optional(),
  evidenceChecked: z.boolean().optional(),
  seenVersion: z.string().max(40).optional(),
  seenOutdated: z.string().max(5000).nullable().optional(),
  seenContact: z.string().uuid().nullable().optional(),
  variables: stringMap.optional(),
  statusParagraph: z.enum(M4_STATUS_PARAGRAPHS).nullable().optional(),
  lastContactKind: z.enum(['confirmed', 'asked']).nullable().optional(),
  includeBlockB: z.boolean().optional(),
  customerActionDue: isoDate.optional(),
  draftSubject: z.string().max(300).optional(),
  draftBody: z.string().max(20000).optional(),
  nextStep: z.object({ what: z.string().max(300), date: isoDate }).optional(),
});

/** PATCH /tasks/:taskId — pick the template part / fill placeholders / edit text. */
router.patch('/tasks/:taskId', validateUuidParams('taskId'), async (c) => {
  const parsed = await parseJson(c, draftPatchSchema);
  if (!parsed.ok) return parsed.res;
  const taskId = c.req.param('taskId') as string;
  try {
    const { seenVersion, draftBody, draftSubject } = parsed.data;
    // A page from before this rule names no version. Its text may be older
    // than what the engine wrote.
    if (!seenVersion && (draftBody ?? draftSubject) !== undefined) {
      const now = await ClientUpdatesService.getTask(taskId);
      if (historyOf(now?.variables ?? null).length)
        throw new Error(DRAFT_CHANGED);
    }
    const task = await ClientUpdatesService.updateTaskDraft(
      taskId,
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, task });
  } catch (error) {
    return fail(c, error, 'Client-update draft edit');
  }
});

/** POST /tasks/:taskId/confirm-dates — checked after a posting-date change. */
router.post(
  '/tasks/:taskId/confirm-dates',
  validateUuidParams('taskId'),
  async (c) => {
    try {
      const task = await ClientUpdatesService.confirmDraftDates(
        c.req.param('taskId') as string,
        actorOf(c)
      );
      return c.json({ success: true, task });
    } catch (error) {
      return fail(c, error, 'Client-update date check');
    }
  }
);

/** What the sender says about the dates in the text: `PromiseAnswer`. */
const promiseAnswer = {
  promisedUpdateDate: isoDate.nullable().optional(),
  otherDates: z.array(isoDate).max(50).optional(),
};
const tellsNews = z
  .object({ news: z.enum(['funds', 'decision']), told: z.boolean() })
  .nullable()
  .optional();
const sendSchema = z.object({
  ...promiseAnswer,
  tellsNews,
  /** Managers only (checked in the service). */
  followUpOverride: z
    .object({
      // Names every day that differs from the plan.
      key: z.string().max(5000),
      reason: z.string().trim().min(3).max(1000),
    })
    .nullable()
    .optional(),
  routineAcknowledgement: z.boolean().optional(),
  statedContactDates: z.array(isoDate).optional(),
  expectedTo: z.string().max(255).nullable().optional(),
  seenVersion: z.string().max(40).optional(),
});

/**
 * POST /tasks/:taskId/send — sends the draft to the client. 409 with
 * `problems` when a pre-send check fails; the task stays open.
 */
router.post(
  '/tasks/:taskId/send',
  validateUuidParams('taskId'),
  requireCapability('customer.contact'),
  async (c) => {
    const parsed = await parseJson(c, sendSchema);
    if (!parsed.ok) return parsed.res;
    try {
      const result = await ClientUpdatesService.sendTask(
        c.req.param('taskId'),
        actorOf(c),
        parsed.data
      );
      if (!result.sent) {
        return c.json({ success: false, ...result }, 409);
      }
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Client-update send');
    }
  }
);

/**
 * POST /tasks/:taskId/discard { reason } — a draft nobody will send, or
 * (whoever may finish it) a six-month review a decision has overtaken.
 */
router.post(
  '/tasks/:taskId/discard',
  validateUuidParams('taskId'),
  requireCapability('customer.contact'),
  async (c) => {
    const parsed = await parseJson(
      c,
      z.object({ reason: z.string().trim().min(3).max(500) })
    );
    if (!parsed.ok) return parsed.res;
    try {
      const taskId = c.req.param('taskId') as string;
      const task = await ClientUpdatesService.getTask(taskId);
      if (
        task?.kind === 'senior_review' &&
        !can(await staffRoleOf(c), 'internal_reviews.answer')
      )
        return c.json(
          { success: false, error: 'Only a manager can close the review' },
          403
        );
      await ClientUpdatesService.discardDraft(
        taskId,
        parsed.data.reason,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Client-update discard');
    }
  }
);

const reviewerSchema = z.object({
  reviewerId: z.string().uuid(),
  reviewerRole: z.enum(REVIEWER_ROLES),
  reviewerName: z.string().trim().max(100).nullable().optional(),
});

const completeSchema = reviewerSchema.extend({
  complaintFiled: z.boolean(),
  reason: z.string().trim().min(3).max(5000),
  clientText: z.string().max(5000).nullable().optional(),
});

/** POST /tasks/:taskId/complete — finish the six-month review (→ M6A / M6B). */
router.post(
  '/tasks/:taskId/complete',
  validateUuidParams('taskId'),
  requireCapability('internal_reviews.answer'),
  async (c) => {
    const parsed = await parseJson(c, completeSchema);
    if (!parsed.ok) return parsed.res;
    try {
      const result = await ClientUpdatesService.completeTask(
        c.req.param('taskId'),
        actorOf(c),
        parsed.data
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Client-update review complete');
    }
  }
);

/** POST /run-daily — what the cron does, on demand. */
router.post('/run-daily', async (c) => {
  try {
    const result = await ClientUpdatesService.runDaily();
    return c.json({ success: true, ...result });
  } catch (error) {
    return fail(c, error, 'Client-update daily run');
  }
});

// ---------------------------------------------------------------------------
// Per-claim case
// ---------------------------------------------------------------------------

/** GET /claims/:id → case fields, milestones, warnings, contacts, tasks, letters, templates */
router.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    const data = await ClientUpdatesService.getAdminCase(c.req.param('id'));
    // The caller gets the call side of the case: no client e-mails, letters,
    // uploads or payment dates.
    if (!can(await staffRoleOf(c), 'cases.work')) {
      const k = data.case;
      return c.json({
        success: true,
        case: {
          claimId: k.claimId,
          claimant: k.claimant,
          pensionOffice: k.pensionOffice,
          submissionDate: k.submissionDate,
          communicationOwner: k.communicationOwner,
          nextClientUpdateDue: k.nextClientUpdateDue,
          nextOfficeAction: k.nextOfficeAction,
          milestones: k.milestones,
        },
        warnings: [],
        latestContact: data.latestContact,
        contacts: data.contacts,
        tasks: [],
        letters: [],
        taskDocuments: [],
        templates: [],
      });
    }
    return c.json({ success: true, ...data });
  } catch (error) {
    return fail(c, error, 'Client-update case');
  }
});

const caseFieldsSchema = z.object({
  pensionOffice: z.string().max(255).nullable().optional(),
  communicationOwner: z.string().max(100).nullable().optional(),
  communicationOwnerEmail: z.string().email().max(255).nullable().optional(),
  reviewer: reviewerSchema.optional(),
  caseManagerSignature: z.string().max(2000).nullable().optional(),
  submissionDate: isoDate.nullable().optional(),
});

/** PATCH /claims/:id — case fields (owner, office, reviewer, signature, posting date). */
router.patch('/claims/:id', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(c, caseFieldsSchema);
  if (!parsed.ok) return parsed.res;
  try {
    const row = await ClientUpdatesService.updateCaseFields(
      c.req.param('id'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, case: row });
  } catch (error) {
    return fail(c, error, 'Client-update case edit');
  }
});

/** Personal takeover of the client contact (task 70). */
router.get('/claims/:id/takeover', validateUuidParams('id'), async (c) => {
  try {
    const takeover = await ContactTakeover.view(
      c.req.param('id') as string,
      actorOf(c).id
    );
    return c.json({ success: true, ...takeover });
  } catch (error) {
    return fail(c, error, 'Client contact takeover');
  }
});

const takeoverReason = z.string().trim().min(3).max(1000);
/** POST { role, reason } — the signed-in person takes over, nobody else. */
router.post(
  '/claims/:id/takeover',
  validateUuidParams('id'),
  requireCapability('customer.takeover'),
  async (c) => {
    const parsed = await parseJson(
      c,
      z.object({
        // One line: it is the last line of the signature.
        role: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .regex(/^[^\r\n]+$/),
        reason: takeoverReason,
      })
    );
    if (!parsed.ok) return parsed.res;
    try {
      const claimId = c.req.param('id') as string;
      await ContactTakeover.start(claimId, actorOf(c), parsed.data);
      return c.json({ success: true }, 201);
    } catch (error) {
      return fail(c, error, 'Client contact takeover');
    }
  }
);

router.post(
  '/claims/:id/takeover/end',
  validateUuidParams('id'),
  requireCapability('customer.takeover'),
  async (c) => {
    const parsed = await parseJson(c, z.object({ reason: takeoverReason }));
    if (!parsed.ok) return parsed.res;
    try {
      const claimId = c.req.param('id') as string;
      await ContactTakeover.end(claimId, actorOf(c), parsed.data.reason);
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Client contact takeover');
    }
  }
);

/** POST /claims/:id/promise-settled { note } — closed case: news given. */
router.post(
  '/claims/:id/promise-settled',
  validateUuidParams('id'),
  async (c) => {
    const parsed = await parseJson(
      c,
      z.object({ note: z.string().trim().min(3).max(1000) })
    );
    if (!parsed.ok) return parsed.res;
    try {
      await ClientUpdatesService.settlePromise(
        c.req.param('id') as string,
        parsed.data.note,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Client-update promise');
    }
  }
);

/**
 * POST /claims/:id/submitted { submissionDate, reason? } — ops confirm the
 * posting date. Another date than the recorded one needs a reason; a date
 * the law firm recorded is corrected on the claim page instead.
 */
router.post('/claims/:id/submitted', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(
    c,
    z.object({
      submissionDate: isoDate,
      reason: z.string().max(2000).nullable().optional(),
    })
  );
  if (!parsed.ok) return parsed.res;
  try {
    const result = await ClientUpdatesService.recordSubmission(
      c.req.param('id'),
      { date: parsed.data.submissionDate, reason: parsed.data.reason },
      actorOf(c)
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return fail(c, error, 'Client-update submitted');
  }
});

/** POST /claims/:id/handoff { handoffDate? } — T1 draft when handed to the firm. */
router.post('/claims/:id/handoff', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(
    c,
    z.object({ handoffDate: isoDate.optional() })
  );
  if (!parsed.ok) return parsed.res;
  try {
    const result = await ClientUpdatesService.onHandedToLawFirm(
      c.req.param('id'),
      parsed.data.handoffDate ?? new Date()
    );
    return c.json({ success: true, ...(result ?? { taskId: null }) });
  } catch (error) {
    return fail(c, error, 'Client-update handoff');
  }
});

const eventSchema = z.object({ receivedAt: isoDate.optional() });

/** Spec v1.5: GPR keeps the CS updates until the payout invitation. */
const keepsSequence = async (claimId: string) =>
  readinessGated(await PayoutFlowService.getClaim(claimId));

/** POST /claims/:id/decision { receivedAt? } — stops the sequence (GPR escrow: keeps it). */
router.post('/claims/:id/decision', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(c, eventSchema);
  if (!parsed.ok) return parsed.res;
  try {
    await ClientUpdatesService.onDecision(
      c.req.param('id'),
      parsed.data.receivedAt
        ? new Date(`${parsed.data.receivedAt}T12:00:00Z`)
        : new Date(),
      actorOf(c),
      { keepSequence: await keepsSequence(c.req.param('id')) }
    );
    return c.json({ success: true });
  } catch (error) {
    return fail(c, error, 'Client-update decision');
  }
});

/** POST /claims/:id/funds { receivedAt? } — as above; flags funds before decision. */
router.post('/claims/:id/funds', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(c, eventSchema);
  if (!parsed.ok) return parsed.res;
  try {
    const result = await ClientUpdatesService.onFundsReceived(
      c.req.param('id'),
      parsed.data.receivedAt
        ? new Date(`${parsed.data.receivedAt}T12:00:00Z`)
        : new Date(),
      actorOf(c),
      { keepSequence: await keepsSequence(c.req.param('id')) }
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return fail(c, error, 'Client-update funds');
  }
});

const officeActionSchema = z.object({
  type: z.enum(OFFICE_ACTION_TYPES),
  label: z.string().min(1).max(255),
  dueDate: isoDate,
  owner: z.string().min(1).max(100),
  status: z.enum(['open', 'done', 'rescheduled']).optional(),
  reason: z.string().max(1000).nullable().optional(),
});

/** PUT /claims/:id/office-action — set, complete or reschedule (with owner + reason). */
router.put('/claims/:id/office-action', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(c, officeActionSchema);
  if (!parsed.ok) return parsed.res;
  const denied = await denyCaller(c, () =>
    callerActionProblem(c.req.param('id') as string, parsed.data)
  );
  if (denied) return denied;
  try {
    const caller = !can(await staffRoleOf(c), 'cases.work');
    const action = await ClientUpdatesService.setOfficeAction(
      c.req.param('id'),
      {
        ...(caller
          ? await callerActionInput(c.req.param('id')!, parsed.data)
          : parsed.data),
        // The caller never replaces a written reminder or a review.
        besideOther: caller,
      },
      actorOf(c)
    );
    return c.json({ success: true, nextOfficeAction: action });
  } catch (error) {
    return fail(c, error, 'Client-update office action');
  }
});

// ---------------------------------------------------------------------------
// Free-text e-mail to the client
// ---------------------------------------------------------------------------

/** GET /claims/:id/message-context → { to, replyTo, brand, fromName } */
router.get(
  '/claims/:id/message-context',
  validateUuidParams('id'),
  async (c) => {
    try {
      const context = await ClientMessagesService.getContext(c.req.param('id'));
      if (!context) {
        return c.json({ success: false, error: 'Claim not found' }, 404);
      }
      return c.json({ success: true, ...context });
    } catch (error) {
      return fail(c, error, 'Client message context');
    }
  }
);

const messageSchema = z.object({
  subject: z.string().max(CLIENT_MESSAGE_LIMITS.subject),
  body: z.string().max(CLIENT_MESSAGE_LIMITS.body),
  ...promiseAnswer,
  tellsNews,
});

/**
 * POST /claims/:id/messages { subject, body, promisedUpdateDate?,
 * otherDates? } — e-mails the client and
 * records the message on the claim timeline. 409 with `problems` when it
 * was not sent (empty text, placeholder left, no address, SES failure).
 * 200 with `sent: false, repeated: true` when the same message had just gone
 * out: nothing new was sent, `recordedAt` is the time of the first one.
 */
router.post(
  '/claims/:id/messages',
  validateUuidParams('id'),
  requireCapability('customer.contact'),
  async (c) => {
    const parsed = await parseJson(c, messageSchema);
    if (!parsed.ok) return parsed.res;
    try {
      const result = await ClientMessagesService.send(
        c.req.param('id'),
        actorOf(c),
        parsed.data
      );
      if (!result.sent && !result.repeated) {
        return c.json({ success: false, ...result }, 409);
      }
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Client message send');
    }
  }
);

// ---------------------------------------------------------------------------
// Contact log CRUD
// ---------------------------------------------------------------------------

const contactSchema = z.object({
  contactDate: isoDate,
  channel: z.enum(CONTACT_CHANNELS),
  type: z.enum(CONTACT_TYPES),
  outcome: z.string().min(1).max(5000),
  summaryEn: z.string().max(5000).nullable().optional(),
  uncertain: z.boolean().optional(),
  customerAction: z.string().max(2000).nullable().optional(),
  customerActionDue: isoDate.nullable().optional(),
  updateWarranted: z.boolean().optional(),
  statusParagraph: z.enum(M4_STATUS_PARAGRAPHS).nullable().optional(),
  infoRequestSource: z.enum(INFO_REQUEST_SOURCES).nullable().optional(),
  newOffice: z.string().max(255).nullable().optional(),
  details: stringMap.nullable().optional(),
  loggedByName: z.string().max(100).nullable().optional(),
  // Documents forwarded: the returned files it was about.
  forwardedFileIds: z.array(z.string().uuid()).max(100).optional(),
});

/** Forwarding needs its proof and its list (routes/document-dispatches). */
const needsDispatch = (c: any) =>
  c.json(
    {
      success: false,
      error:
        'Record this on the claim under "Forwarded to the pension office", with the proof and the documents that were sent',
    },
    400
  );

router.get('/claims/:id/contacts', validateUuidParams('id'), async (c) => {
  try {
    const contacts = await ClientUpdatesService.listContacts(c.req.param('id'));
    return c.json({ success: true, contacts });
  } catch (error) {
    return fail(c, error, 'Client-update contacts');
  }
});

/**
 * POST /claims/:id/contacts — log a contact. With updateWarranted the
 * matching e-mail is drafted as a task (returned as `taskId`).
 */
router.post('/claims/:id/contacts', validateUuidParams('id'), async (c) => {
  const parsed = await parseJson(c, contactSchema);
  if (!parsed.ok) return parsed.res;
  const denied = await denyCaller(c, () => callerContactProblem(parsed.data));
  if (denied) return denied;
  if (parsed.data.type === 'documents_forwarded') return needsDispatch(c);
  try {
    const result = await ClientUpdatesService.logContact(
      c.req.param('id'),
      // A caller logs under their own name.
      can(await staffRoleOf(c), 'cases.work')
        ? parsed.data
        : { ...parsed.data, loggedByName: null },
      actorOf(c)
    );
    return c.json({ success: true, ...result }, 201);
  } catch (error) {
    return fail(c, error, 'Client-update contact create');
  }
});

router.patch(
  '/contacts/:contactId',
  validateUuidParams('contactId'),
  async (c) => {
    const parsed = await parseJson(c, contactSchema.partial());
    if (!parsed.ok) return parsed.res;
    if (parsed.data.type === 'documents_forwarded') return needsDispatch(c);
    try {
      const contact = await ClientUpdatesService.updateContact(
        c.req.param('contactId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, contact });
    } catch (error) {
      return fail(c, error, 'Client-update contact edit');
    }
  }
);

router.delete(
  '/contacts/:contactId',
  validateUuidParams('contactId'),
  async (c) => {
    try {
      await ClientUpdatesService.deleteContact(
        c.req.param('contactId'),
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Client-update contact delete');
    }
  }
);

export default router;
