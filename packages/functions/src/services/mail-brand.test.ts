import { describe, expect, it } from 'vitest';
import {
  clientReplyTo,
  MAIL_BRANDS,
  defaultMailBrand,
  mailBrandForClaim,
} from './mail-brand';
import { createHash } from 'crypto';
import {
  generateContractWithdrawalEmailText,
  generateMagicLinkEmailHtml,
  generateMagicLinkEmailText,
  gprBrandedEmail,
  gprContractWithdrawalEmail,
  gprMagicLinkEmail,
  portalSignInEmail,
  renderBrandedEmailHtml,
  renderBrandedEmailText,
  staffSignInEmail,
} from './email';
import { env } from '../utils/env';
import {
  renderPayoutEmailHtml,
  renderPayoutEmailText,
} from './gpr-payout/email-templates/layout';
import { buildWithdrawalDeclaration } from './contract-withdrawal';

describe('clientReplyTo', () => {
  it('GPR: always the refund mailbox, whatever is stored on the claim', () => {
    for (const owner of ['anna@example.com', ' a@example.com; b@example.com'])
      expect(clientReplyTo(owner, 'gpr')).toBe(
        'refund@germanypensionrefund.com'
      );
  });

  it('CompanyPension: the case owner when one is set (first of a list)', () => {
    expect(clientReplyTo(' a@x.de ; b@x.de', 'companypension')).toBe('a@x.de');
  });

  it("otherwise the brand's mailbox", () => {
    expect(clientReplyTo(null, 'gpr')).toBe('refund@germanypensionrefund.com');
    expect(clientReplyTo('  ', 'gpr')).toBe('refund@germanypensionrefund.com');
    expect(clientReplyTo(undefined, 'companypension')).toBe(
      'support@companypension.de'
    );
  });
});

describe('mail brand', () => {
  it('follows the claim: DRV refunds are GPR, the rest CompanyPension', () => {
    expect(mailBrandForClaim({ caseType: 'drv_refund' }, undefined)).toBe(
      'gpr'
    );
    expect(mailBrandForClaim({ applicationId: 'app-1' }, undefined)).toBe(
      'gpr'
    );
    expect(mailBrandForClaim({ caseType: 'bav_cashout' }, undefined)).toBe(
      'companypension'
    );
    expect(mailBrandForClaim({ caseType: 'vbl_refund' }, undefined)).toBe(
      'companypension'
    );
  });

  it('production (MAIL_BRAND=gpr) is GPR for every mail', () => {
    expect(mailBrandForClaim({ caseType: 'bav_cashout' }, 'gpr')).toBe('gpr');
    expect(defaultMailBrand('gpr')).toBe('gpr');
    expect(defaultMailBrand(undefined)).toBe('companypension');
  });
});

const withdrawal = {
  fullName: 'Erika Specimen',
  claimId: '11111111-2222-3333-4444-555555555555',
  pensionTypeOrInstitution: 'Deutsche Rentenversicherung',
  declarationText: 'I hereby withdraw my Germany Pension Refund contract.',
  receivedAt: new Date('2026-12-04T10:00:00Z'),
  applicationAlreadySubmitted: true,
};

describe('GPR withdrawal confirmation', () => {
  const mail = gprContractWithdrawalEmail('erika@example.com', withdrawal);
  const html = renderPayoutEmailHtml(mail);
  const text = renderPayoutEmailText(mail);

  it('carries the GPR name and support address, never CompanyPension', () => {
    expect(mail.subject).toBe(
      'Confirmation of your Germany Pension Refund contract withdrawal'
    );
    for (const part of [html, text]) {
      expect(part).not.toContain('CompanyPension');
      expect(part).toContain('refund@germanypensionrefund.com');
    }
    expect(text).toContain(
      'Germany Pension Refund is operated by ATLAES GmbH.'
    );
  });

  it('keeps the facts of the CompanyPension mail', () => {
    expect(text).toContain(`Claim ID: ${withdrawal.claimId}`);
    expect(text).toContain('Received: 2026-12-04 10:00:00 UTC');
    expect(text).toContain('Application already submitted: Yes');
    expect(text).toContain(withdrawal.declarationText);
  });

  it('leaves the CompanyPension mail unchanged', () => {
    const cp = generateContractWithdrawalEmailText('erika@example.com', {
      ...withdrawal,
      brand: 'companypension',
    });
    expect(cp).toContain(
      'Confirmation of your CompanyPension contract withdrawal'
    );
    expect(cp).toContain('CompanyPension is operated by ATLAES GmbH.');
  });
});

describe('GPR law-firm and ops mails', () => {
  it('renders an ops notice in the GPR layout without a sign-off', () => {
    const mail = gprBrandedEmail({
      subject: 'Client updates: 1 warning on 2026-12-04',
      heading: 'Cases needing attention in the client-update engine',
      paragraphs: ['ERIKA SPECIMEN: posting date unconfirmed'],
      cta: { label: 'Open the claim in the admin', url: 'https://a.example' },
    });
    const html = renderPayoutEmailHtml(mail);
    const text = renderPayoutEmailText(mail);
    expect(text).toContain(
      'Cases needing attention in the client-update engine'
    );
    expect(text).toContain('Open the claim in the admin: https://a.example');
    expect(text).not.toContain('Best regards');
    expect(html).not.toContain('Best regards');
    expect(html).not.toContain('CompanyPension');
  });

  it('signs a law-firm mail with the GPR team', () => {
    const text = renderPayoutEmailText(
      gprBrandedEmail({
        subject: 'Your Germany Pension Refund partner portal access (Firm)',
        heading: 'Welcome to the Germany Pension Refund partner portal',
        paragraphs: ['You have been invited.'],
        signature: MAIL_BRANDS.gpr.team,
      })
    );
    expect(text).toContain('Best regards,\nGermany Pension Refund Team');
  });

  it('writes the fixed words in German for the law-firm portal mails', () => {
    const mail = gprBrandedEmail({
      lang: 'de',
      subject: 'Ihr Anmeldelink für das Kanzleiportal',
      heading: 'Anmeldung im Kanzleiportal',
      paragraphs: ['Bitte melden Sie sich an.'],
      cta: { label: 'Im Kanzleiportal anmelden', url: 'https://a.example' },
      signature: MAIL_BRANDS.gpr.team,
    });
    const html = renderPayoutEmailHtml(mail);
    const text = renderPayoutEmailText(mail);
    expect(html).toContain('<html lang="de"');
    expect(text).toContain(
      'Mit freundlichen Grüßen\nGermany Pension Refund Team'
    );
    for (const body of [html, text]) {
      expect(body).toContain('Falls die Schaltfläche nicht funktioniert');
      expect(body).toContain('wird von der ATLAES GmbH betrieben.');
      expect(body).not.toMatch(/Best regards|is operated by|If the button/);
    }
  });
});

describe('withdrawal declaration', () => {
  it('names the brand of the claim', () => {
    const gpr = buildWithdrawalDeclaration({
      pensionTypeOrInstitution: 'Deutsche Rentenversicherung',
      applicationAlreadySubmitted: true,
      brand: 'gpr',
    });
    expect(gpr).toContain(
      'I hereby withdraw my Germany Pension Refund contract associated with Deutsche Rentenversicherung.'
    );
    expect(gpr).toContain("Germany Pension Refund's authorization");
    expect(gpr).not.toContain('CompanyPension');
  });

  it('keeps the CompanyPension wording word for word', () => {
    const cp = buildWithdrawalDeclaration({
      pensionTypeOrInstitution: 'VBL',
      applicationAlreadySubmitted: false,
    });
    expect(cp).toBe(
      'I hereby withdraw my CompanyPension contract associated with VBL.\n\n' +
        'CompanyPension will stop processing your application. Any applicable ' +
        'refund or amount payable will be determined according to the ' +
        'services already provided and the withdrawal terms applicable to ' +
        'your contract.'
    );
  });
});

describe('sign-in mails', () => {
  const magicLinkUrl = 'https://a.example/auth?token=t';
  const hash = (...parts: string[]) =>
    createHash('sha256')
      .update(parts.join('\n--\n'))
      .digest('hex')
      .slice(0, 16);

  it('client and portal mails are unchanged to the byte', () => {
    const gprClient = gprMagicLinkEmail(magicLinkUrl);
    const portal = portalSignInEmail({ magicLinkUrl, brand: 'companypension' });
    const portalGpr = gprBrandedEmail(
      portalSignInEmail({ magicLinkUrl, brand: 'gpr' })
    );
    // The logo comes from the configured site.
    const site = env.FRONTEND_URL.replace(/\/$/, '');
    const html = (text: string) => text.replaceAll(site, 'SITE');
    // Taken from the code before staff got their own wording.
    expect({
      companypension: hash(
        html(generateMagicLinkEmailHtml(magicLinkUrl)),
        generateMagicLinkEmailText(magicLinkUrl)
      ),
      gpr: hash(
        gprClient.subject,
        renderPayoutEmailHtml(gprClient),
        renderPayoutEmailText(gprClient)
      ),
      portal: hash(
        portal.subject,
        html(renderBrandedEmailHtml(portal)),
        renderBrandedEmailText(portal)
      ),
      portalGpr: hash(
        portalGpr.subject,
        renderPayoutEmailHtml(portalGpr),
        renderPayoutEmailText(portalGpr)
      ),
    }).toEqual({
      companypension: '111288ab5c0ed353',
      gpr: '1b4e95e962614038',
      portal: '3a9dce7387150ddd',
      portalGpr: '1608374848bff5ed',
    });
  });

  it('staff get the operations wording, in both layouts', () => {
    const mail = staffSignInEmail({ magicLinkUrl });
    expect(mail.subject).toBe(
      'Your sign-in link for CompanyPension Operations'
    );
    const gpr = gprBrandedEmail(mail);
    expect(gpr.subject).toBe(mail.subject);
    for (const body of [
      renderBrandedEmailHtml(mail),
      renderBrandedEmailText(mail),
      renderPayoutEmailHtml(gpr),
      renderPayoutEmailText(gpr),
    ]) {
      expect(body).toContain('signs you in to the operations site');
      expect(body).toContain('valid for 15 minutes');
      expect(body).toContain('did not request');
      expect(body).toContain(magicLinkUrl);
      expect(body).not.toMatch(/secure claim|your .*claim/i);
    }
  });
});
