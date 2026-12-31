// Daily job for orders the client left unanswered for 24 months (SST
// `sst.aws.Cron`, see resources/services/index.ts): opens one review with a
// staff task per order for a manager. Ends nothing and sends nothing; does
// nothing until a manager sets a start date in the settings.
import { problemText, runInactiveOrders } from './services/inactive-orders';
import {
  recordRun,
  type NoteProblem,
  type NoteWarning,
} from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem, warn: NoteWarning) {
  try {
    const result = await runInactiveOrders();
    const text = problemText(result);
    if (text) warn(text);
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    logger.error('Inactive orders failed', toErrorMeta(error));
    problem('Inactive orders', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Inactive orders failed' }),
    };
  }
}

export const handler = (_event: unknown) => recordRun('inactive_orders', run);
