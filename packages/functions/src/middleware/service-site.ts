/**
 * Keeps the two client sites apart on the server (utils/site-service.ts).
 *  - `/api/claims/:id/**`: a claim of the other service is not found, for
 *    every route there, also one added later.
 *  - `/api/account/**`: the screens of the GPR site. The CompanyPension site
 *    has none of them, so nothing is found from there.
 * Lists and claim ids in a request body are checked in their routes.
 */

import type { Context, Next } from 'hono';
import { isOtherServiceClaim } from '../services/service-scope';
import { siteServiceOf } from '../utils/site-service';
import { authMiddleware } from './auth';

export const originOf = (c: Context) =>
  c.req.header('origin') ?? c.req.header('referer');

export const siteOf = (c: Context) => siteServiceOf(originOf(c));

/** 401 comes first, so nobody learns from the answer which ids exist. */
const notFound = (c: Context, error: string) =>
  authMiddleware(c, async () => {
    c.res = c.json({ success: false, error }, 404);
  });

const decoded = (segment: string | undefined) => {
  try {
    return decodeURIComponent(segment ?? '');
  } catch {
    return '';
  }
};

export const claimSiteGate = async (c: Context, next: Next) => {
  // /api/claims/:id
  const id = decoded(c.req.path.split('/')[3]);
  if (await isOtherServiceClaim(siteOf(c), id))
    return notFound(c, 'Claim not found');
  return next();
};

export const accountSiteGate = async (c: Context, next: Next) =>
  siteOf(c) === 'company_pension'
    ? notFound(c, 'No application found')
    : next();
