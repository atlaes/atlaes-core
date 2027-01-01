/**
 * Every e-mail a GPR client gets can be answered: replies go to the refund
 * mailbox (launch task 75). CompanyPension and VBL mails stay as they were.
 *   pnpm vitest run src/services/client-reply-to.test.ts
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => {
  process.env.SST_RESOURCE_AtlaesEmail = '{}';
  return [] as { input: any }[];
});
vi.mock('@aws-sdk/client-ses', () => {
  class Command {
    constructor(public input: unknown) {}
  }
  return {
    SESClient: class {
      send = async (c: { input: any }) => void sent.push(c);
    },
    SendEmailCommand: Command,
    SendRawEmailCommand: Command,
  };
});
vi.mock('./ops-settings', async (original) => {
  const real = await original<typeof import('./ops-settings')>();
  vi.spyOn(real.OpsSettingsService, 'payoutSigner').mockResolvedValue({
    senderName: 'Germany Pension Refund',
    teamName: 'Germany Pension Refund Team',
    caseTeamName: 'Your Case Management Team',
  } as never);
  return real;
});

import * as email from './email';
import {
  sendClientUpdateEmail,
  sendTaskNoticeEmail,
} from './client-updates/emails/send';
import { TEMPLATES } from './client-updates/emails/templates';
import { sendLeadMail } from './leads/emails/send';
import { clientReplyTo, type MailBrand } from './mail-brand';
import { sendRawPayoutEmail } from './payout-emails/send';

const REFUND = 'refund@germanypensionrefund.com';
const to = 'ana@example.com';
const withdrawal = {
  fullName: 'Ana Silva',
  claimId: 'c1',
  pensionTypeOrInstitution: 'DRV',
  declarationText: 'I withdraw.',
  receivedAt: new Date('2026-12-04T10:00:00Z'),
  applicationAlreadySubmitted: false,
};

/** Client mails of services/email.ts, by exported name. */
const CLIENT_MAILS: Record<string, (brand: MailBrand) => Promise<boolean>> = {
  sendMagicLinkEmail: (b) =>
    email.sendMagicLinkEmail(to, 'https://app.example.com/x', b),
  sendClaimStoppedEmail: (b) => email.sendClaimStoppedEmail(to, b),
  sendContractWithdrawalEmail: (brand) =>
    email.sendContractWithdrawalEmail(to, { ...withdrawal, brand }),
  sendClientMessageEmail: (brand) =>
    email.sendClientMessageEmail(to, { subject: 'S', body: 'B', brand }),
  sendClaimCorrectionRequestEmail: (brand) =>
    email.sendClaimCorrectionRequestEmail(to, {
      firstName: 'Ana',
      message: 'Sign page 2',
      documentLabel: null,
      dueDate: null,
      taskUrl: null,
      brand,
    }),
  sendFileFromConfirmEmail: (brand) =>
    email.sendFileFromConfirmEmail(to, {
      firstName: 'Ana',
      fileFrom: '2027-03-01',
      accountUrl: 'https://app.example.com/account',
      brand,
    }),
};
/** Not to a GPR client: VBL reminders, the firm, staff. */
const OTHER_MAILS = [
  'sendVblReminderSetEmail',
  'sendVblReminderDueEmail',
  'sendLawFirmInviteEmail',
  'sendPaymentPortalEmail',
  'sendPortalSignInEmail',
  'sendStaffSignInEmail',
];

beforeEach(() => void sent.splice(0));

describe('GPR client mails', () => {
  it('no mail is missing from this test', () => {
    const known = [...Object.keys(CLIENT_MAILS), ...OTHER_MAILS].sort();
    const all = Object.keys(email)
      .filter((k) => /^send(?!Ops)/.test(k))
      .sort();
    expect(all).toEqual(known);
  });

  it.each(Object.keys(CLIENT_MAILS))('%s', async (name) => {
    await CLIENT_MAILS[name]('gpr');
    await CLIENT_MAILS[name]('companypension');
    expect(sent.map((c) => c.input.ReplyToAddresses)).toEqual([
      [REFUND],
      undefined,
    ]);
  });

  it.each(Object.values(TEMPLATES))('client update $key', async (t) => {
    await sendClientUpdateEmail({
      to,
      subject: t.subject,
      paragraphs: t.paragraphs,
      fromName: 'Germany Pension Refund',
      replyTo: clientReplyTo('someone@example.com', 'gpr'),
    });
    expect(sent[0].input.ReplyToAddresses).toEqual([REFUND]);
  });

  it('payout and lead mails; a staff notice has none', async () => {
    await sendRawPayoutEmail({
      to,
      fromName: 'Germany Pension Refund',
      subject: 'S',
      html: '<p>x</p>',
      text: 'x',
      replyTo: clientReplyTo(null, 'gpr'),
    });
    expect(sent[0].input.RawMessage.Data.toString()).toContain(
      `Reply-To: ${REFUND}`
    );
    await sendLeadMail({ to, subject: 'S', text: 'x' }, 'test');
    expect(sent[1].input.ReplyToAddresses).toEqual([REFUND]);
    await sendTaskNoticeEmail({ to, subject: 'S', lines: [], caseUrl: 'x' });
    expect(sent[2].input.ReplyToAddresses).toBeUndefined();
  });

  it('nobody sends an update, payout or notice mail without a reply address', () => {
    const calls: string[] = [];
    for (const file of readdirSync(__dirname, {
      recursive: true,
    }) as string[]) {
      if (!/\.ts$/.test(file) || /\.test\.ts$/.test(file)) continue;
      const source = readFileSync(join(__dirname, file), 'utf8');
      for (const m of source.matchAll(
        /await (?:(?:sendClientUpdateEmail|sendRawPayoutEmail)\(|mailClientUpdate\([^,()]+, )\{[\s\S]*?\n\s*\}\);/g
      ))
        calls.push(/replyTo:/.test(m[0]) ? 'ok' : `${file}: ${m[0]}`);
    }
    expect(calls).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
  });
});
