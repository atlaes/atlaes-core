/** The paper originals' part of the daily run (client-updates-cron). */
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import type { NoteProblem } from '../scheduled-runs';
import { endSigningOfPosted, openSignatureTasks } from './exits';
import { openRequestTasks, resetStalePacks } from './index';
import { openStuckMailTasks, sendDueReceiptMails } from './receipt-mail';

export async function runPaperOriginalsDaily(problem: NoteProblem) {
  /** One step that fails leaves the others alone. */
  const step = async <T>(run: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await whenTableExists(run, none);
    } catch (error) {
      logger.error('Paper originals daily run failed', toErrorMeta(error));
      problem('Paper originals', error);
      return none;
    }
  };
  const packs = await step(() => resetStalePacks(), 0);
  const tasks = await step(() => openRequestTasks(), 0);
  const ended = await step(() => endSigningOfPosted(), {
    ended: 0,
    failed: 0,
  });
  if (ended.failed)
    problem(
      'Signing again of posted applications',
      `${ended.failed} not ended, see the log`
    );
  const signatures = await step(() => openSignatureTasks(), 0);
  const mails = await step(() => sendDueReceiptMails(), { sent: 0, failed: 0 });
  const stuck = await step(() => openStuckMailTasks(), 0);
  if (mails.failed)
    problem('Postal receipt e-mails', `${mails.failed} not sent`);
  return { packs, tasks, ended, signatures, mails, stuck };
}
