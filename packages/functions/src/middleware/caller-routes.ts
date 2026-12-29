/**
 * The admin routes open to the caller role; everything else under an
 * admin gate is closed to it, new routes included (handover v1.2 ch. 02:
 * assigned calls, call recording and next follow-up; no case search,
 * unassigned files, client e-mail, payment or admin action).
 *
 * "Assigned" is today's pension office call list: a claim is open to the
 * caller while it has an entry there.
 */

import type { Context } from 'hono';
import { isUuid } from './validate-uuid';

const CLAIM = '/api/admin/client-updates/claims/([^/]+)';

const CLAIM_ROUTES: [method: string, path: RegExp][] = [
  ['GET', new RegExp(`^${CLAIM}$`)],
  ['GET', new RegExp(`^${CLAIM}/contacts$`)],
  ['POST', new RegExp(`^${CLAIM}/contacts$`)],
  ['PUT', new RegExp(`^${CLAIM}/office-action$`)],
];

export async function callerMayUse(c: Context): Promise<boolean> {
  const { method, path } = c.req;
  if (method === 'GET' && path === '/api/admin/follow-ups')
    return (c.req.query('list') ?? 'office') === 'office';
  if (method === 'GET' && path === '/api/admin/follow-ups/counts') return true;

  for (const [m, re] of CLAIM_ROUTES) {
    const claimId = m === method ? re.exec(path)?.[1] : undefined;
    if (!claimId) continue;
    if (!isUuid(claimId)) return false;
    // Loaded on use: the service pulls in most of the claim code.
    const { FollowUpsService } = await import('../services/follow-ups');
    return FollowUpsService.onOfficeList(claimId);
  }
  return false;
}
