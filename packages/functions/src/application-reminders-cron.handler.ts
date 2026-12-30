// Hourly job for the reminders of unfinished GPR applications (SST
// `sst.aws.Cron`, see resources/services/index.ts): 24 hours and 7 days
// after the client's last step. Sends nothing until a manager sets a start
// date in the settings (services/application-reminders).
import { sendApplicationReminders } from './services/application-reminders';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem) {
  try {
    const result = await sendApplicationReminders();
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    logger.error('Application reminders failed', toErrorMeta(error));
    problem('Application reminders', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Application reminders failed' }),
    };
  }
}

export const handler = (_event: unknown) =>
  recordRun('application_reminders', run);
