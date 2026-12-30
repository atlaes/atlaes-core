// Daily cron for the escrow payout e-mails (owner spec 30 Oct 2026; SST
// `sst.aws.Cron`, see resources/services/index.ts). Sends the due
// E1–E5 e-mails and reminders and opens the payout tasks; every case
// action also runs the engine at once, so the cron only catches timers.
// After that, in the time that is left: matched releases whose Lexware
// invoice is missing. A Lexware that hangs must not hold up the e-mails.
import { PayoutEmailService } from './services/payout-emails';
import { PayoutFlowService } from './services/payout-flow';
import { logger, toErrorMeta } from './utils/logger';

export const handler = async (
  _event: unknown,
  context?: { getRemainingTimeInMillis?: () => number }
) => {
  const emails = await PayoutEmailService.runDaily().catch((error: unknown) => {
    logger.error('Payout e-mails cron failed', toErrorMeta(error));
    return null;
  });
  const invoices = await PayoutFlowService.sweepMissingInvoices({
    timeLeftMs: () => context?.getRemainingTimeInMillis?.() ?? Infinity,
  }).catch((error: unknown) => {
    logger.error('Missing invoice check failed', toErrorMeta(error));
    return null;
  });
  if (!emails)
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Payout e-mails cron failed', invoices }),
    };
  return { statusCode: 200, body: JSON.stringify({ ...emails, invoices }) };
};
