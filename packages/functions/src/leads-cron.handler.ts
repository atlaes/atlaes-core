// Daily waiting-period reminder for guide leads (sst.aws.Cron in
// resources/services/index.ts). Replaces checkV0900Reminders() /
// checkGuideReminders() from the Apps Script.
import { processDueReminders } from './services/leads';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem) {
  const startedAt = new Date();
  try {
    const result = await processDueReminders(startedAt);
    return {
      statusCode: 200,
      body: JSON.stringify({
        ok: true,
        ranAt: startedAt.toISOString(),
        ...result,
      }),
    };
  } catch (error) {
    logger.error('Lead reminder cron failed', toErrorMeta(error));
    problem('Reminders', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ ok: false, ranAt: startedAt.toISOString() }),
    };
  }
}

export const handler = (_event: unknown) => recordRun('leads_reminders', run);
