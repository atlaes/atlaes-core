// Hostnames per stage, in one place.
//
// atlaes.de (Route 53 zone in the deploying account): SST creates the
// certificates and DNS records itself.
//   staging     staging.atlaes.de, staging.{vbl,gpr,admin,api}.atlaes.de
//   production  atlaes.de (ATLAES site), admin.atlaes.de, api.atlaes.de
//
// germanypensionrefund.com (production GPR site): DNS stays at Wix, so SST
// creates no records there. The certificate is requested by hand in ACM
// (us-east-1, validated with a CNAME at Wix) and passed in as
// GPR_CERT_ARN; a wildcard *.germanypensionrefund.com + apex certificate
// covers new., www. and the apex alike. The host then gets a CNAME at Wix
// pointing at the CloudFront address the deploy prints (sst.config.ts
// outputs). The site starts on new.germanypensionrefund.com for testing
// (not indexed) and becomes the main one later by changing GPR_DOMAIN.

const production = $app.stage === 'production';

function hostFromEnv(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) {
    throw new Error(`${name} must be a bare hostname (got "${value}")`);
  }
  return value;
}

export const WEBSITE_HOST = production ? 'atlaes.de' : 'staging.atlaes.de';
export const GPR_HOST = production
  ? hostFromEnv('GPR_DOMAIN', 'new.germanypensionrefund.com')
  : 'staging.gpr.atlaes.de';
export const ADMIN_HOST = production
  ? 'admin.atlaes.de'
  : 'staging.admin.atlaes.de';
export const API_HOST = production ? 'api.atlaes.de' : 'staging.api.atlaes.de';

export const GPR_URL = `https://${GPR_HOST}`;
export const ADMIN_URL = `https://${ADMIN_HOST}`;
export const API_URL = `https://${API_HOST}`;

/**
 * Domain of the GPR site: on production a Wix-hosted name with a
 * hand-made certificate; elsewhere the Route 53 name.
 */
export function gprDomain() {
  if (!production) return GPR_HOST;
  const cert = process.env.GPR_CERT_ARN?.trim() ?? '';
  if (!cert.startsWith('arn:aws:acm:us-east-1:')) {
    throw new Error(
      'GPR_CERT_ARN must be the ARN of an issued ACM certificate in us-east-1 ' +
        `covering ${GPR_HOST} (its DNS is at Wix, so SST cannot create one).`
    );
  }
  return { name: GPR_HOST, dns: false as const, cert };
}

/**
 * Mail sender. Production sends as Germany Pension Refund from its own
 * verified domain; staging keeps the CompanyPension address verified in
 * the staging account.
 */
export const SENDER_DOMAIN = production
  ? 'germanypensionrefund.com'
  : 'atlaes.de';
export const SES_FROM_EMAIL = production
  ? 'noreply@germanypensionrefund.com'
  : 'noreply@companypension.de';
