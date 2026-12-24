import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { isLinked } from '../../../utils/sst-links';
import { env } from '../../../utils/env';
import { isE2eTestAddress } from '../../../utils/e2e';
import { logger, toErrorMeta } from '../../../utils/logger';
import { splitRecipients } from '../../../utils/email-recipients';
import { OpsSettingsService } from '../../ops-settings';
import { leadsConfig } from '../config';
import { mailbox } from '../../../utils/mail-headers';

const sesClient = new SESClient({ region: env.SES_REGION });

/**
 * Same availability probe as services/email.ts (utils/sst-links):
 * the Fargate backend gets `SST_RESOURCE_AtlaesEmail`, the reminder cron
 * (an sst.aws.Function) only gets the encrypted link bundle that
 * `Resource` reads.
 */
function isSesAvailable(): boolean {
  return isLinked('AtlaesEmail');
}

export interface LeadMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends from "<sender name in Settings> <LEADS_FROM_EMAIL>" with Reply-To set to
 * the team mailbox. Logs instead of sending when SES is not linked (local
 * dev). Returns false on failure; callers decide whether that matters.
 */
export async function sendLeadMail(
  mail: LeadMail,
  logLabel: string
): Promise<boolean> {
  // Bounce protection: @e2e.test (staging e2e suite) is never handed to SES.
  if (isE2eTestAddress(mail.to)) {
    logger.info(
      `[Email] Not sending ${logLabel} to e2e test address: ${mail.to}`,
      {
        subject: mail.subject,
      }
    );
    return true;
  }
  if (!isSesAvailable()) {
    logger.info(`[Email] Would send ${logLabel} to: ${mail.to}`, {
      subject: mail.subject,
    });
    return true;
  }
  try {
    const { senderName } = await OpsSettingsService.payoutSigner();
    await sesClient.send(
      new SendEmailCommand({
        Source: mailbox(senderName, leadsConfig.fromEmail),
        ReplyToAddresses: [leadsConfig.replyTo],
        Destination: { ToAddresses: splitRecipients(mail.to) },
        Message: {
          Subject: { Data: mail.subject, Charset: 'UTF-8' },
          Body: {
            Text: { Data: mail.text, Charset: 'UTF-8' },
            ...(mail.html
              ? { Html: { Data: mail.html, Charset: 'UTF-8' } }
              : {}),
          },
        },
      })
    );
    logger.info(`${logLabel} sent to: ${mail.to}`);
    return true;
  } catch (error) {
    logger.error(`Failed to send ${logLabel}:`, toErrorMeta(error));
    return false;
  }
}
