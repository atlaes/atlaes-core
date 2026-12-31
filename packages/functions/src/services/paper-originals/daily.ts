/** The paper originals' part of the daily run (client-updates-cron). */
import { logger, toErrorMeta } from '../../utils/logger';
import type { NoteProblem } from '../scheduled-runs';
import { openRequestTasks } from './index';
import { sendDueReceiptMails } from './receipt-mail';

export async function runPaperOriginalsDaily(problem: NoteProblem) {
  try {
    const tasks = await openRequestTasks();
    const mails = await sendDueReceiptMails();
    if (mails.failed)
      problem('Postal receipt e-mails', `${mails.failed} not sent`);
    return { tasks, mails };
  } catch (error) {
    logger.error('Paper originals daily run failed', toErrorMeta(error));
    problem('Paper originals', error);
    return null;
  }
}
