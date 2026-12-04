import { SENDER_DOMAIN } from '../domains';

// SES domain identity; linking it grants the backend and crons the send
// permission.
//
// Staging: atlaes.de, with DKIM and DMARC records created in Route 53. The
// sender address noreply@companypension.de is a separately verified
// identity in the staging account.
//
// Production (own AWS account): germanypensionrefund.com, whose DNS is at
// Wix. SST creates the identity only; add its three DKIM CNAME records
// (SES console > Identities > germanypensionrefund.com) and a _dmarc TXT
// record at Wix by hand. SES production access must be requested once in
// that account, or mail only reaches verified addresses.
export const email =
  $app.stage === 'production'
    ? new sst.aws.Email('AtlaesEmail', {
        sender: SENDER_DOMAIN,
        dns: false,
      })
    : new sst.aws.Email('AtlaesEmail', {
        sender: SENDER_DOMAIN,
        dmarc: 'v=DMARC1; p=quarantine;',
      });
