/**
 * Client account (GPR `/account`): the Submitted-stage panel, letters the
 * client received directly, and documents for an open customer task.
 * Mounted at /api/account. All routes need the client's JWT.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ClientUpdatesService } from '../services/client-updates';
import { ClientRequestError, LIMITS } from '../services/client-requests';
import {
  answerRequest,
  askForHelp,
  askForMoreTime,
} from '../services/client-requests/client';

const account = new Hono();

/** The case the client looks at, in an account with more than one. */
const claimId = (c: Context) => c.req.query('claim') || null;

account.use('*', authMiddleware);

/**
 * GET /api/account/case
 * Panel data: stage, next update by, next step, latest contact, customer
 * task (or "Nothing at the moment"), activity from verified events,
 * sent updates and documents. 404 when the user has no submitted claim.
 */
account.get('/case', async (c) => {
  try {
    const user = c.get('user');
    const panel = await ClientUpdatesService.getAccountCase(
      user.id,
      claimId(c),
      c.req.query('task') || null
    );
    if (!panel) {
      return c.json({ success: false, error: 'No application found' }, 404);
    }
    return c.json({ success: true, ...panel });
  } catch (error) {
    logger.error('Account case error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load account' }, 500);
  }
});

/** GET /api/account/updates — every update sent (the "All updates" screen). */
account.get('/updates', async (c) => {
  try {
    const user = c.get('user');
    const panel = await ClientUpdatesService.getAccountCase(
      user.id,
      claimId(c)
    );
    if (!panel) {
      return c.json({ success: false, error: 'No application found' }, 404);
    }
    return c.json({ success: true, updates: panel.updates });
  } catch (error) {
    logger.error('Account updates error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load updates' }, 500);
  }
});

/** GET /api/account/documents — claim documents, letters, task uploads. */
account.get('/documents', async (c) => {
  try {
    const user = c.get('user');
    const panel = await ClientUpdatesService.getAccountCase(
      user.id,
      claimId(c)
    );
    if (!panel) {
      return c.json({ success: false, error: 'No application found' }, 404);
    }
    return c.json({ success: true, documents: panel.documents });
  } catch (error) {
    logger.error('Account documents error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load documents' }, 500);
  }
});

/**
 * POST /api/account/letters — multipart/form-data
 *   file (PDF/JPG/PNG ≤ 10MB), receivedDate? (YYYY-MM-DD), note?
 */
account.post('/letters', async (c) => {
  try {
    const user = c.get('user');
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) {
      return c.json({ success: false, error: 'No file provided' }, 400);
    }
    const receivedDateRaw = form.get('receivedDate');
    const receivedDate =
      typeof receivedDateRaw === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(receivedDateRaw)
        ? receivedDateRaw
        : null;
    const noteRaw = form.get('note');
    const note =
      typeof noteRaw === 'string' ? noteRaw.slice(0, 2000) || null : null;
    const result = await ClientUpdatesService.uploadLetter(user.id, file, {
      receivedDate,
      note,
      claimId: claimId(c),
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upload failed';
    if (
      message === 'No application found' ||
      message.startsWith('File size') ||
      message.startsWith('Invalid file type')
    ) {
      return c.json(
        { success: false, error: message },
        message === 'No application found' ? 404 : 400
      );
    }
    logger.error('Account letter upload error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Upload failed' }, 500);
  }
});

/**
 * POST /api/account/tasks/:id/documents — multipart/form-data
 *   file (PDF/JPG/PNG ≤ 10MB). `:id` = the id of an open request from
 *   GET /case → anythingToDo.tasks.
 */
account.post('/tasks/:id/documents', validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) {
      return c.json({ success: false, error: 'No file provided' }, 400);
    }
    const result = await ClientUpdatesService.uploadTaskDocument(
      user.id,
      c.req.param('id'),
      file
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upload failed';
    if (error instanceof ClientRequestError) {
      return c.json(
        { success: false, error: message, code: error.code },
        error.status
      );
    }
    if (
      message.startsWith('File size') ||
      message.startsWith('Invalid file type')
    ) {
      return c.json({ success: false, error: message }, 400);
    }
    logger.error('Account task upload error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Upload failed' }, 500);
  }
});

const answerBody = z.object({
  text: z.string().trim().min(1, 'Please write your answer').max(LIMITS.answer),
});
const helpBody = z.object({
  message: z.string().trim().max(LIMITS.help).nullish(),
});
const moreTimeBody = z.object({ expectedDate: z.string().max(10) });

/** The three JSON routes of a request; the service checks whose it is. */
const taskRoute =
  <T extends z.ZodTypeAny>(
    schema: T,
    run: (userId: string, id: string, data: z.output<T>) => Promise<object>
  ) =>
  async (c: Context) => {
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid input',
        },
        400
      );
    try {
      const id = c.req.param('id') as string;
      const result = await run(c.get('user').id, id, parsed.data);
      return c.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof ClientRequestError)
        return c.json(
          { success: false, error: error.message, code: error.code },
          error.status
        );
      logger.error('Account task error:', toErrorMeta(error));
      return c.json({ success: false, error: 'Something went wrong' }, 500);
    }
  };

/** POST /api/account/tasks/:id/answer { text } — an answer in writing. */
account.post(
  '/tasks/:id/answer',
  validateUuidParams('id'),
  taskRoute(answerBody, (userId, id, d) => answerRequest(userId, id, d.text))
);

/** POST /api/account/tasks/:id/help { message? } — "I need help". */
account.post(
  '/tasks/:id/help',
  validateUuidParams('id'),
  taskRoute(helpBody, (userId, id, d) =>
    askForHelp(userId, id, d.message || null)
  )
);

/** POST /api/account/tasks/:id/more-time { expectedDate: YYYY-MM-DD } */
account.post(
  '/tasks/:id/more-time',
  validateUuidParams('id'),
  taskRoute(moreTimeBody, (userId, id, d) =>
    askForMoreTime(userId, id, d.expectedDate)
  )
);

export default account;
