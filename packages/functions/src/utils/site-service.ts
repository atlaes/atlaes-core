/**
 * Which service's site a request comes from, by the origin the browser
 * sends: Germany Pension Refund (apps/gpr) or CompanyPension (apps/vbl).
 * One account can hold claims of both (handover 10-12, 10-14), and each site
 * works on its own only. Null for anything else (admin portal, scripts,
 * server to server): nothing is narrowed then, the usual ownership checks
 * apply. This keeps services apart, it is not an access right: every claim
 * is still checked to be the client's own.
 */

import type { ServiceName } from '../services/service-events';

export type SiteService = Extract<ServiceName, 'gpr' | 'company_pension'>;

const GPR_HOSTS = [
  'germanypensionrefund.com',
  'www.germanypensionrefund.com',
  'new.germanypensionrefund.com',
  'de.germanypensionrefund.com',
  'gpr.atlaes.de',
  'staging.gpr.atlaes.de',
  'localhost:3002',
  '127.0.0.1:3002',
];
const COMPANY_PENSION_HOSTS = [
  'companypension.de',
  'www.companypension.de',
  'vblrefund.com',
  'www.vblrefund.com',
  'vbl.atlaes.de',
  'staging.vbl.atlaes.de',
  'localhost:3000',
  '127.0.0.1:3000',
];

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).host.toLowerCase() : null;
  } catch {
    return null;
  }
};

export function siteServiceOf(
  origin: string | null | undefined,
  gprSite: string | undefined = process.env.GPR_FRONTEND_URL
): SiteService | null {
  const host = hostOf(origin);
  if (!host) return null;
  if (host === hostOf(gprSite) || GPR_HOSTS.includes(host)) return 'gpr';
  return COMPANY_PENSION_HOSTS.includes(host) ? 'company_pension' : null;
}

/** The two sites per stage; the first entry is production. */
const SITES: Record<SiteService, { name: string; urls: string[] }> = {
  gpr: {
    name: 'Germany Pension Refund',
    urls: [
      'https://www.germanypensionrefund.com',
      'https://staging.gpr.atlaes.de',
      'http://localhost:3002',
    ],
  },
  company_pension: {
    name: 'CompanyPension',
    urls: [
      'https://companypension.de',
      'https://staging.vbl.atlaes.de',
      'http://localhost:3000',
    ],
  },
};

/**
 * A contract withdrawal declared on the wrong site. For the lawyer to
 * confirm; the only place with this wording.
 */
export const WITHDRAWAL_OTHER_SITE_TEXT =
  'This contract is with {{site}}, so it cannot be withdrawn from here. Please declare your withdrawal on the {{site}} website: {{url}}';

export interface OtherSite {
  name: string;
  url: string;
  /** What to tell a client who wants to withdraw from a contract there. */
  withdrawal: string;
}

/** The other service's site, of the stage the request came from. */
export function otherSite(
  site: SiteService,
  origin: string | null | undefined,
  gprSite: string | undefined = process.env.GPR_FRONTEND_URL
): OtherSite {
  const other = site === 'gpr' ? 'company_pension' : 'gpr';
  const host = hostOf(origin) ?? '';
  const stage = /^(localhost|127\.)/.test(host)
    ? 2
    : host.startsWith('staging.')
      ? 1
      : 0;
  const { name, urls } = SITES[other];
  const url = ((other === 'gpr' && gprSite?.trim()) || urls[stage]).replace(
    /\/+$/,
    ''
  );
  return {
    name,
    url,
    withdrawal: WITHDRAWAL_OTHER_SITE_TEXT.split('{{site}}')
      .join(name)
      .replace('{{url}}', `${url}/withdraw-contract`),
  };
}
