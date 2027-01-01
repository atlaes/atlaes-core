/**
 * Admin routes of the DRV letter queue (services/drv-letters) that came
 * with it. No middleware here: each part is mounted inside a router that
 * has the login and the staff check.
 *
 *  - `letterQueue`        in /api/admin/letters
 *  - `claimLetters`       in /api/admin (paths of a claim)
 *  - `outsidePayments`    in /api/admin/payouts
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { denyWithout } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { isIsoDate, todayBerlin } from '../services/payout-flow/deadlines';
import {
  CORRESPONDENCE_ALLOWED_TYPES,
  CORRESPONDENCE_MAX_BYTES,
} from '../services/law-firm';
import {
  LawFirmLettersService,
  LetterError,
  loadLetter,
} from '../services/law-firm-letters';
import { closeAsCopy } from '../services/drv-letters/decision-copies';
import { readLetter, uploadForStaff } from '../services/drv-letters/intake';
import {
  LETTER_TABS,
  listQueue,
  type LetterTab,
} from '../services/drv-letters/queue';
import {
  lettersToTransfer,
  transferLetters,
} from '../services/drv-letters/transfer';
import { ClientFileError, ClientFilesService } from '../services/client-files';
import {
  OutsideError,
  OutsideHandoffService,
} from '../services/outside-handoffs';
import { StatementImportService } from '../services/statement-import';
import { PayoutFlowService } from '../services/payout-flow';
import { newerUncheckedDecision } from '../services/unchecked-decisions';

type Result = Record<string, unknown>;

/** Runs the handler; known errors keep their text and status. */
const run =
  (fallback: string, handler: (c: Context) => Promise<Result | Response>) =>
  async (c: Context) => {
    try {
      const out = await handler(c);
      return out instanceof Response ? out : c.json({ success: true, ...out });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (
        error instanceof LetterError ||
        error instanceof OutsideError ||
        error instanceof ClientFileError
      )
        return c.json(
          {
            success: false,
            error: error.message,
            ...('code' in error && error.code ? { code: error.code } : {}),
          },
          error.status
        );
      logger.error(`${fallback}:`, toErrorMeta(error));
      return c.json({ success: false, error: fallback }, 500);
    }
  };

const id = (c: Context, name = 'id') => c.req.param(name) as string;
const me = (c: Context) => c.get('user').id as string;
const json = (c: Context): Promise<unknown> =>
  c.req.json().catch(() => ({}) as unknown);

const text = (label: string, max: number) =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} is too long`);
const day = (label: string) =>
  text(label, 10).refine(isIsoDate, `${label}: use YYYY-MM-DD`);

const outsideFields = {
  externalReference: text('The reference outside the platform', 200),
  responsiblePerson: text('The responsible person', 200),
  // A deadline that has passed is recorded as it is, and shown as missed.
  deadline: z
    .string()
    .trim()
    .refine((d) => !d || isIsoDate(d), 'The deadline: use YYYY-MM-DD')
    .nullish()
    .transform((d) => d || null),
  noDeadlineReason: z
    .string()
    .trim()
    .max(500, 'The reason is too long')
    .nullish()
    .transform((r) => r || null),
  handoffNote: text('What was handed over', 2000),
};
const outsideInput = z
  .object(outsideFields)
  .refine((o) => o.deadline || o.noDeadlineReason, {
    message: 'Give the deadline, or say why there is none',
  })
  .transform((o) => (o.deadline ? { ...o, noDeadlineReason: null } : o));
/** Payments: a manager says why it is not the money recorded by hand. */
const recordedInput = z.object({
  recordedReason: z.string().trim().min(3).max(2000).optional(),
  duplicateEvidence: z.string().trim().min(3).max(1000).optional(),
});
const noteInput = z.object({ note: text('A note', 2000) });
const reasonInput = z.object({ reason: text('A reason', 2000) });

// ------------------------------------------------------------------ queue

export const letterQueue = new Hono();

letterQueue.get(
  '/queue',
  run('Failed to load letters', async (c) => {
    const tab = c.req.query('tab') as LetterTab | undefined;
    return {
      ...(await listQueue({
        tab: tab && LETTER_TABS.includes(tab) ? tab : 'pending',
        q: c.req.query('q'),
        page: Number(c.req.query('page')) || 1,
        pageSize: Number(c.req.query('pageSize')) || undefined,
      })),
    };
  })
);

letterQueue.get(
  '/transfer',
  run('Failed to count letters', async () => ({
    waiting: await lettersToTransfer(),
  }))
);

letterQueue.post(
  '/transfer',
  run('Failed to transfer letters', async (c) => {
    const denied = await denyWithout(c, 'tasks.manage');
    return denied ?? { ...(await transferLetters(me(c))) };
  })
);

letterQueue.get(
  '/:id',
  validateUuidParams('id'),
  run('Failed to load letter', async (c) => ({
    letter: await LawFirmLettersService.getAdmin(id(c)),
  }))
);

letterQueue.post(
  '/:id/read',
  validateUuidParams('id'),
  run('Failed to read the letter', async (c) => {
    const letter = await loadLetter(id(c));
    if (letter.status !== 'needs_review')
      throw new LetterError(
        'Invalid: only a letter that needs matching can be read again',
        409
      );
    await readLetter(letter.id, { actorId: me(c) });
    return { letter: await LawFirmLettersService.getAdmin(letter.id) };
  })
);

// The client's copy is the decision that was published: nothing to check.
letterQueue.post(
  '/:id/duplicate',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const { claimId } = await loadLetter(id(c));
    const before = claimId ? await newerUncheckedDecision(claimId) : null;
    const result = await closeAsCopy(id(c), me(c));
    if (result === 'nothing_published')
      throw new LetterError('No decision is published on this claim yet', 409);
    if (result === 'not_open')
      throw new LetterError(
        'This is not an open copy of a refund decision. Please reload.',
        409
      );
    const letter = await LawFirmLettersService.getAdmin(id(c));
    // Funds that waited only for this check are compared again.
    if (claimId)
      await PayoutFlowService.uncheckedSettled(claimId, { id: me(c) }, before);
    return { letter };
  })
);

letterQueue.post(
  '/:id/outside',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const input = outsideInput.parse(await json(c));
    await OutsideHandoffService.handOver('letter', id(c), input, me(c));
    return { letter: await LawFirmLettersService.getAdmin(id(c)) };
  })
);

letterQueue.post(
  '/:id/outside/acknowledge',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const { note } = noteInput.parse(await json(c));
    await OutsideHandoffService.acknowledge('letter', id(c), note, me(c));
    return { letter: await LawFirmLettersService.getAdmin(id(c)) };
  })
);

letterQueue.post(
  '/:id/outside/reverse',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const { reason } = reasonInput.parse(await json(c));
    await OutsideHandoffService.reverse('letter', id(c), reason, me(c));
    return { letter: await LawFirmLettersService.getAdmin(id(c)) };
  })
);

// ------------------------------------------------------------------ claim

export const claimLetters = new Hono();

// "Upload DRV letter": a letter staff received by e-mail (multipart).
claimLetters.post(
  '/claims/:id/drv-letters',
  validateUuidParams('id'),
  run('Failed to upload letter', async (c) => {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0)
      throw new LetterError('Please choose a file');
    if (file.size > CORRESPONDENCE_MAX_BYTES)
      throw new LetterError('The file is larger than 10 MB');
    if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type))
      throw new LetterError('Allowed files: PDF, JPG, PNG');
    const field = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value : undefined;
    };
    const input = z
      .object({
        receivedDate: day('The receipt date').refine(
          (d) => d <= todayBerlin(),
          'The receipt date is in the future'
        ),
        emailFrom: text('Who sent the e-mail', 255),
        note: z.string().trim().max(2000).optional(),
      })
      .parse({
        receivedDate: field('receivedDate'),
        emailFrom: field('emailFrom'),
        note: field('note'),
      });
    if (!(await LawFirmLettersService.mayReceive(id(c))))
      throw new LetterError(
        'DRV letters can only be uploaded to a submitted GPR claim',
        409
      );
    const { letterId, duplicate } = await uploadForStaff(
      { claimId: id(c), file, ...input },
      me(c)
    );
    return {
      duplicate,
      letter: await LawFirmLettersService.getAdmin(letterId),
    };
  })
);

claimLetters.get(
  '/claims/:id/client-files',
  validateUuidParams('id'),
  run('Failed to load files', async (c) => ({
    files: await ClientFilesService.list(id(c)),
  }))
);

claimLetters.get(
  '/claims/:id/client-files/:fileId/download',
  validateUuidParams('id', 'fileId'),
  run('Failed to open file', async (c) => ({
    ...(await ClientFilesService.open(id(c), id(c, 'fileId'), me(c))),
  }))
);

claimLetters.post(
  '/claims/:id/client-files/:fileId/reviewed',
  validateUuidParams('id', 'fileId'),
  run('Failed to save', async (c) => {
    await ClientFilesService.markReviewed(id(c), id(c, 'fileId'), me(c));
    return { files: await ClientFilesService.list(id(c)) };
  })
);

// --------------------------------------------------------------- payments

export const outsidePayments = new Hono();

outsidePayments.get(
  '/outside',
  run('Failed to load payments', async () => ({
    payments: await OutsideHandoffService.listPayments(),
  }))
);

outsidePayments.post(
  '/reconciliation/:id/outside',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const body = await json(c);
    const input = outsideInput.parse(body);
    const { recordedReason, duplicateEvidence } = recordedInput.parse(body);
    // Money that was booked before is a manager's, as for assigning it.
    const denied = await denyWithout(c, 'money.reassign');
    if (denied && (await StatementImportService.wasBookedBefore(id(c))))
      return denied;
    try {
      return {
        outside: await OutsideHandoffService.handOver(
          'statement_line',
          id(c),
          input,
          me(c),
          { recordedReason: denied ? null : recordedReason, duplicateEvidence }
        ),
      };
    } catch (error) {
      if (
        denied &&
        error instanceof OutsideError &&
        error.code === 'recorded_by_hand'
      )
        return (
          (await denyWithout(c, 'money.reassign', error.message)) ?? denied
        );
      throw error;
    }
  })
);

outsidePayments.post(
  '/reconciliation/:id/outside/acknowledge',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const { note } = noteInput.parse(await json(c));
    return {
      outside: await OutsideHandoffService.acknowledge(
        'statement_line',
        id(c),
        note,
        me(c)
      ),
    };
  })
);

// Back to the unmatched payments: from there it can be booked again.
outsidePayments.post(
  '/reconciliation/:id/outside/reverse',
  validateUuidParams('id'),
  run('Failed to save', async (c) => {
    const denied = await denyWithout(c, 'money.reassign');
    if (denied) return denied;
    const { reason } = reasonInput.parse(await json(c));
    await OutsideHandoffService.reverse('statement_line', id(c), reason, me(c));
    return {};
  })
);
