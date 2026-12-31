// Daily job for the reminders about documents a client still owes (SST
// `sst.aws.Cron`, see resources/services/index.ts), and the staff task when
// they do not help. Does nothing until a manager sets a start date in the
// settings (services/client-reminders).
import { problemText, runDocumentReminders } from './services/client-reminders';
import {
  recordRun,
  type NoteProblem,
  type NoteWarning,
} from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem, warn: NoteWarning) {
  try {
    const result = await runDocumentReminders();
    const text = problemText(result);
    if (text) warn(text);
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    logger.error('Document reminders failed', toErrorMeta(error));
    problem('Document reminders', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Document reminders failed' }),
    };
  }
}

export const handler = (_event: unknown) =>
  recordRun('document_reminders', run);
