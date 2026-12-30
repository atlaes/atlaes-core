// Daily job for the retention trial runs (SST `sst.aws.Cron`, see
// resources/services/index.ts). Prepares the run of the quarter and, in
// January, the one of the year, each once; off until a manager turns it on
// under Privacy requests → Retention. It lists records and opens a staff
// task; it deletes nothing and sends nothing.
import { RetentionService } from './services/privacy/retention';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem) {
  try {
    const result = await RetentionService.runDaily();
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (error) {
    logger.error('Retention trial run failed', toErrorMeta(error));
    problem('Retention trial run', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Retention trial run failed' }),
    };
  }
}

export const handler = (_event: unknown) => recordRun('retention', run);
