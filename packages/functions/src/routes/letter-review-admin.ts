/**
 * Reading a DRV letter: text, translation, values to confirm and the check
 * of the German original. Mounted in `adminLetters` (/api/admin/letters),
 * which has the login and the staff check; callers do not get in there.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { staffRoleOf } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ORIGINAL_OUTCOMES } from '../drizzle/schema/letter-texts';
import { LetterError, loadLetter } from '../services/law-firm-letters';
import {
  decideFact,
  FactError,
  factInput,
  letterReview,
} from '../services/drv-letters/facts';
import {
  mayCheckOriginal,
  recordOriginalCheck,
} from '../services/drv-letters/original-check';
import { requestTranslation } from '../services/drv-letters/translation';
import { OpsSettingsService } from '../services/ops-settings';

export const letterReviewRoutes = new Hono();

const checkInput = z.object({
  outcome: z.enum(ORIGINAL_OUTCOMES),
  note: z
    .string({ required_error: 'A note is required' })
    .trim()
    .min(3, 'Say in a few words what the letter is about, or what is missing')
    .max(2000),
});

const viewer = async (c: Context) => ({
  id: c.get('user').id as string,
  role: await staffRoleOf(c),
});

/** Does the work, then answers with the review as it is now. */
const answer =
  (work: (c: Context, letterId: string) => Promise<void>) =>
  async (c: Context) => {
    try {
      const letterId = c.req.param('id') as string;
      await work(c, letterId);
      const review = await letterReview(
        await loadLetter(letterId),
        await viewer(c)
      );
      return c.json({ success: true, review });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof LetterError || error instanceof FactError)
        return c.json(
          {
            success: false,
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
          },
          error.status
        );
      logger.error('Letter review failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save' }, 500);
    }
  };

const json = (c: Context): Promise<unknown> => c.req.json().catch(() => ({}));

letterReviewRoutes.get(
  '/:id/review',
  validateUuidParams('id'),
  answer(async () => undefined)
);

letterReviewRoutes.post(
  '/:id/facts',
  validateUuidParams('id'),
  answer(async (c, letterId) =>
    decideFact(letterId, factInput.parse(await json(c)), await viewer(c))
  )
);

letterReviewRoutes.post(
  '/:id/original-checked',
  validateUuidParams('id'),
  answer(async (c, letterId) => {
    const input = checkInput.parse(await json(c));
    await loadLetter(letterId);
    const { id, role } = await viewer(c);
    if (!(await mayCheckOriginal(id, role)))
      throw new FactError(
        'Only a German reader can confirm the original. A manager names them under Settings → Customer communication.',
        403,
        'german_reader_only'
      );
    const result = await recordOriginalCheck(letterId, input, id);
    if (result !== 'saved')
      throw new LetterError(
        result === 'closed'
          ? 'This letter is closed already. Please reload.'
          : 'This letter came in before translations: no check is needed.',
        409
      );
  })
);

letterReviewRoutes.post(
  '/:id/translate',
  validateUuidParams('id'),
  answer(async (_c, letterId) => {
    await loadLetter(letterId);
    if (!(await OpsSettingsService.letterTranslation()).enabled)
      throw new LetterError(
        'The translation of letters is turned off. A manager can turn it on under Settings.',
        409,
        'translation_off'
      );
    if (!(await requestTranslation(letterId)))
      throw new LetterError(
        'There is nothing to translate on this letter. Please reload.',
        409
      );
  })
);
