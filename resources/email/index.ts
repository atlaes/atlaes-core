// SES identity for atlaes.de (DKIM, DMARC and a configuration set). The
// backend and crons send from noreply@companypension.de, a separately
// verified identity in the same account; this link grants the send
// permission (ses:SendEmail on "*").
//
// An SES identity exists once per AWS account and region. Staging created
// it. Production must say which case it is in, with SES_IDENTITY_MODE
// (GitHub variable in the production environment):
//   reuse  — production is in the same AWS account as staging: reference
//            staging's identity instead of creating a second one (which
//            would fail and fight staging over the DNS records).
//   create — production has its own AWS account: create the identity and
//            its DNS records there. companypension.de must also be verified
//            in that account, and SES production access requested.
const SENDER_DOMAIN = 'atlaes.de';

function productionIdentityMode(): 'reuse' | 'create' {
  const mode = process.env.SES_IDENTITY_MODE?.trim();
  if (mode !== 'reuse' && mode !== 'create') {
    throw new Error(
      'SES_IDENTITY_MODE must be "reuse" (same AWS account as staging) or ' +
        '"create" (separate account) to deploy production.'
    );
  }
  return mode;
}

export const email =
  $app.stage === 'production' && productionIdentityMode() === 'reuse'
    ? sst.aws.Email.get('AtlaesEmail', SENDER_DOMAIN)
    : new sst.aws.Email('AtlaesEmail', {
        sender: SENDER_DOMAIN,
        dmarc: 'v=DMARC1; p=quarantine;',
      });
