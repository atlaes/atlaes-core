// Daily cron for the client-update engine (SST `sst.aws.Cron`, see
// resources/services/index.ts). Drafts the scheduled client update ≥ 1
// working day before it is due, opens the senior review at + 6 months,
// keeps the office action current and mails ops the warnings.
// It also runs the law-firm overdue check (pack downloaded, no submission
// date after 7 days → one ops e-mail per case); this function already has
// the ops address and the admin URL that check needs.
// And the ATLAES check's daily part (services/claim-review.ts): approved
// claims whose earliest filing date has come go to the firm, and clients
// waiting for that date get the "has anything changed?" mail.
import { ClaimReviewService } from './services/claim-review';
import { ClientUpdatesService } from './services/client-updates';
import { LawFirmService } from './services/law-firm';
import { logger, toErrorMeta } from './utils/logger';

async function runOverdueCheck(): Promise<number | null> {
  try {
    return await LawFirmService.warnOverdueSubmissions();
  } catch (error) {
    logger.error('Law-firm overdue check failed', toErrorMeta(error));
    return null;
  }
}

async function runReviewDaily(): Promise<{
  released: number;
  confirmationsSent: number;
} | null> {
  try {
    return await ClaimReviewService.runDaily();
  } catch (error) {
    logger.error('Claim review daily run failed', toErrorMeta(error));
    return null;
  }
}

export const handler = async (_event: unknown) => {
  const overdueWarningsSent = await runOverdueCheck();
  const review = await runReviewDaily();
  try {
    const result = await ClientUpdatesService.runDaily();
    return {
      statusCode: 200,
      body: JSON.stringify({
        ...result,
        warnings: result.warnings.length,
        overdueWarningsSent,
        review,
      }),
    };
  } catch (error) {
    logger.error('Client updates cron failed', toErrorMeta(error));
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: 'Client updates cron failed',
        overdueWarningsSent,
        review,
      }),
    };
  }
};
