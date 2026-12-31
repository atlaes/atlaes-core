// Daily job for DRV letters (SST `sst.aws.Cron`, see
// resources/services/index.ts): takes up letters whose reading or
// translation got stuck. The backend does the same every few minutes; this
// run is recorded, so Settings → Scheduled runs shows when it fails. Text is
// only sent for translation while a manager has that turned on.
import { sweepLetterReading } from './services/drv-letters/reading-sweep';
import { translationsDone } from './services/drv-letters/translation';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem) {
  try {
    const result = await sweepLetterReading();
    // Reading starts a translation; the function would stop it halfway.
    await translationsDone();
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    logger.error('Letter reading run failed', toErrorMeta(error));
    problem('Letter reading run', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Letter reading run failed' }),
    };
  }
}

export const handler = (_event: unknown) => recordRun('letter_reading', run);
