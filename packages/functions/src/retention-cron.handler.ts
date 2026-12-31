// Daily job for the retention trial runs (SST `sst.aws.Cron`, see
// resources/services/index.ts). Prepares the run of the quarter and, in
// January, the one of the year, each once; off until a manager turns it on
// under Privacy requests → Retention. It lists records and opens a staff
// task. From the start date a manager sets, it also sends the one notice to
// each inactive account approved for deletion. It deletes nothing.
import { DeletionNoticeService } from './services/privacy/deletion-notices';
import { RetentionService } from './services/privacy/retention';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { logger, toErrorMeta } from './utils/logger';

async function run(problem: NoteProblem) {
  const body: Record<string, unknown> = {};
  let failed = false;
  for (const [step, work] of [
    ['Retention trial run', () => RetentionService.runDaily()],
    ['Deletion notices', () => DeletionNoticeService.runDaily()],
  ] as const) {
    try {
      Object.assign(body, await work());
    } catch (error) {
      logger.error(`${step} failed`, toErrorMeta(error));
      problem(step, error);
      failed = true;
    }
  }
  return failed
    ? {
        statusCode: 500,
        body: JSON.stringify({ error: 'Retention job failed' }),
      }
    : { statusCode: 200, body: JSON.stringify(body) };
}

export const handler = (_event: unknown) => recordRun('retention', run);
