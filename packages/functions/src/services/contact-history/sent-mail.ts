/**
 * Notes in the audit log that one of these e-mails went out, for the contact
 * history. For sendings that leave no record of their own. Call it only
 * after the mail service took the e-mail. Not on the claim's timeline: its
 * newest row with 'rejected' says who closed the claim, and the client sees
 * its rows.
 */
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs } from '../../drizzle/schema/shared';

export const RECORDED_MAILS = [
  'correction_request_emailed',
  'claim_stopped_emailed',
  'withdrawal_confirmation_emailed',
] as const;

/** Never throws: the e-mail is out, whatever happens here. */
export async function recordSentMail(
  claimId: string,
  action: (typeof RECORDED_MAILS)[number]
): Promise<void> {
  try {
    await db
      .insert(auditLogs)
      .values({ action, resource: 'claim', resourceId: claimId });
  } catch (error) {
    logger.error('Sent e-mail not recorded', {
      claimId,
      action,
      ...toErrorMeta(error),
    });
  }
}
