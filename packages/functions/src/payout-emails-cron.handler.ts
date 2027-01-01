// Daily cron for the escrow payout e-mails (owner spec 30 Oct 2026; SST
// `sst.aws.Cron`, see resources/services/index.ts). Sends the due
// E1–E5 e-mails and reminders and opens the payout tasks; every case
// action also runs the engine at once, so the cron only catches timers.
// After that, in the time that is left: matched releases whose Lexware
// invoice is missing. A Lexware that hangs must not hold up the e-mails.
import { OldProcessService } from './services/old-process';
import { PayoutEmailService } from './services/payout-emails';
import { PayoutFlowService } from './services/payout-flow';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { updateStart } from './services/update-start';
import { logger, toErrorMeta } from './utils/logger';

interface LambdaContext {
  getRemainingTimeInMillis?: () => number;
}

async function run(problem: NoteProblem, context?: LambdaContext) {
  // First: a payout of somebody the old process paid sends no e-mail.
  const oldProcess = await OldProcessService.sweep().catch((error: unknown) => {
    logger.error('Old process check failed', toErrorMeta(error));
    problem('Comparison with the old process', error);
    return null;
  });
  if (!(await updateStart().catch(() => null)))
    problem(
      'Payouts from before the update',
      new Error(
        'the moment of the update is not recorded, so every payout counts as older: no automatic invoices, and no daily e-mails to clients unless a manager let them go under After the update'
      )
    );
  const emails = await PayoutEmailService.runDaily().catch((error: unknown) => {
    logger.error('Payout e-mails cron failed', toErrorMeta(error));
    problem('Payout e-mails', error);
    return null;
  });
  const invoices = await PayoutFlowService.sweepMissingInvoices({
    timeLeftMs: () => context?.getRemainingTimeInMillis?.() ?? Infinity,
  }).catch((error: unknown) => {
    logger.error('Missing invoice check failed', toErrorMeta(error));
    problem('Missing invoice check', error);
    return null;
  });
  if (!emails)
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Payout e-mails cron failed', invoices }),
    };
  return {
    statusCode: 200,
    body: JSON.stringify({ ...emails, invoices, oldProcess }),
  };
}

export const handler = (_event: unknown, context?: LambdaContext) =>
  recordRun('payout_emails', (problem) => run(problem, context));
