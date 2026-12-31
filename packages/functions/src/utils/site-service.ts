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
