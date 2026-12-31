// Daily cron for the client-update engine (SST `sst.aws.Cron`, see
// resources/services/index.ts). Drafts the scheduled client update ≥ 1
// working day before it is due, opens the senior review at + 6 months,
// keeps the office action current and mails ops the warnings.
// It also runs the law-firm overdue check (pack downloaded, no submission
// date after 7 days → one ops e-mail per case, CompanyPension only: GPR has
// figures for managers instead); this function already has
// the ops address and the admin URL that check needs.
// And the ATLAES check's daily part (services/claim-review.ts): approved
// claims whose earliest filing date has come go to the firm (a GPR claim
// gets a staff task instead: only a person releases it), and clients
// waiting for that date get the "has anything changed?" mail. Orders get the
// one invitation to the identity step instead (services/identity-window).
// Then the paper originals: a staff task per client to ask, and postal
// receipt e-mails not sent yet (services/paper-originals/daily.ts).
// The rewards of friend referrals too: a staff task, nothing is paid.
// Last, the staff tasks are compared with the work behind them
// (services/staff-tasks/sources.ts, daily), and overdue ones are shown to a
// manager; it sends nothing. Each run is recorded for the managers
// (services/scheduled-runs.ts); a part that failed marks it as failed.
import { ClaimReviewService } from './services/claim-review';
import { ClientUpdatesService } from './services/client-updates';
import { runFriendReferralsDaily } from './services/friend-referrals/rewards';
import { LawFirmService } from './services/law-firm';
import { sendIdentityInvitations } from './services/identity-window';
import { runPaperOriginalsDaily } from './services/paper-originals/daily';
import { runMilestonesDaily } from './services/refund-milestones';
import { recordRun, type NoteProblem } from './services/scheduled-runs';
import { StaffTaskSources } from './services/staff-tasks/sources';
import { logger, toErrorMeta } from './utils/logger';

async function runOverdueCheck(problem: NoteProblem): Promise<number | null> {
  try {
    return await LawFirmService.warnOverdueSubmissions();
  } catch (error) {
    logger.error('Law-firm overdue check failed', toErrorMeta(error));
    problem('Law-firm overdue check', error);
    return null;
  }
}

async function runReviewDaily(problem: NoteProblem): Promise<{
  released: number;
  readyForRelease: number;
  confirmationsSent: number;
} | null> {
  try {
    return await ClaimReviewService.runDaily();
  } catch (error) {
    logger.error('Claim review daily run failed', toErrorMeta(error));
    problem('Claim review', error);
    return null;
  }
}

async function runInvitations(
  problem: NoteProblem
): Promise<{ sent: number; failed: number } | null> {
  try {
    const result = await sendIdentityInvitations();
    if (result.failed)
      problem('Identity invitations', `${result.failed} not sent`);
    return result;
  } catch (error) {
    logger.error('Identity invitations failed', toErrorMeta(error));
    problem('Identity invitations', error);
    return null;
  }
}

async function runTasksDaily(
  problem: NoteProblem
): Promise<Awaited<ReturnType<typeof StaffTaskSources.daily>> | null> {
  try {
    const result = await StaffTaskSources.daily();
    if (result.alerted === null)
      problem('Alerts for overdue staff tasks', 'see the log');
    return result;
  } catch (error) {
    logger.error('Staff task check failed', toErrorMeta(error));
    problem('Staff task check', error);
    return null;
  }
}

async function run(problem: NoteProblem) {
  const overdueWarningsSent = await runOverdueCheck(problem);
  const review = await runReviewDaily(problem);
  const identityInvitations = await runInvitations(problem);
  const paperOriginals = await runPaperOriginalsDaily(problem);
  const friendReferrals = await runFriendReferralsDaily(problem);
  try {
    const result = await ClientUpdatesService.runDaily();
    const staffTasks = await runTasksDaily(problem);
    // Last: it reads every claim, and may not hold up the others.
    const milestones = await runMilestonesDaily(problem);
    return {
      statusCode: 200,
      body: JSON.stringify({
        ...result,
        warnings: result.warnings.length,
        overdueWarningsSent,
        review,
        identityInvitations,
        paperOriginals,
        friendReferrals,
        milestones,
        staffTasks,
      }),
    };
  } catch (error) {
    logger.error('Client updates cron failed', toErrorMeta(error));
    problem('Client updates', error);
    const staffTasks = await runTasksDaily(problem);
    const milestones = await runMilestonesDaily(problem);
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: 'Client updates cron failed',
        overdueWarningsSent,
        review,
        identityInvitations,
        paperOriginals,
        friendReferrals,
        milestones,
        staffTasks,
      }),
    };
  }
}

export const handler = (_event: unknown) => recordRun('client_updates', run);
