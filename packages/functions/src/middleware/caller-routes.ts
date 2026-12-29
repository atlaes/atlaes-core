/**
 * The admin routes open to the caller role; everything else under an
 * admin gate is closed to it, new routes included (handover v1.2 ch. 02:
 * assigned calls, call recording and next follow-up; no case search,
 * unassigned files, client e-mail, payment or admin action).
 *
 * "Assigned" is today's pension office call list: a claim is open to the
 * caller while it has an entry there. Logging a successful call closes that
 * entry, so the claim stays open to the person who logged it for the rest
 * of the day's work (24 hours) or until the next action is set, which puts
 * it back on the list.
 */

import type { Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  clientContactLog,
  type NextOfficeAction,
} from '../drizzle/schema/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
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
    return (
      (await FollowUpsService.onOfficeList(claimId)) ||
      (await justCompletedCall(claimId, c.get('user').id))
    );
  }
  return false;
}

const COMPLETED_CALL_MS = 24 * 60 * 60 * 1000;

async function officeActionOf(
  claimId: string
): Promise<NextOfficeAction | null> {
  const [row] = await db
    .select({ action: claimCase.nextOfficeAction })
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  return row?.action ?? null;
}

/** This person's own call completed the office action, and none follows. */
async function justCompletedCall(
  claimId: string,
  userId: string
): Promise<boolean> {
  const action = await officeActionOf(claimId);
  if (action?.status !== 'done' || !action.contactLogId || !action.completedAt)
    return false;
  if (Date.now() - Date.parse(action.completedAt) > COMPLETED_CALL_MS)
    return false;
  const [own] = await db
    .select({ id: clientContactLog.id })
    .from(clientContactLog)
    .where(
      and(
        eq(clientContactLog.id, action.contactLogId),
        eq(clientContactLog.claimId, claimId),
        eq(clientContactLog.loggedBy, userId)
      )
    )
    .limit(1);
  return !!own;
}

/** The result of a call: reached the office, or did not. */
const CALLER_CONTACT_TYPES = ['status_enquiry', 'unsuccessful_attempt'];
/** Calls the caller may plan. */
const CALLER_ACTION_TYPES = ['status_enquiry', 'follow_up'];
/** Calls that may be on the list; the last one comes from a transfer. */
const CALL_ACTION_TYPES = [
  ...CALLER_ACTION_TYPES,
  'confirm_receipt_new_office',
];

/** Why the caller may not log this contact, or null. */
export function callerContactProblem(input: {
  type: string;
  customerAction?: string | null;
  updateWarranted?: boolean;
}): string | null {
  if (!CALLER_CONTACT_TYPES.includes(input.type))
    return 'Your role can log a call to the pension office or an unsuccessful attempt. Please ask a case manager to record anything else.';
  if (input.customerAction?.trim() || input.updateWarranted)
    return 'Your role cannot set a client task or prepare an e-mail to the client. Put it in the outcome and tell the case manager.';
  return null;
}

/** Why the caller may not set this office action, or null. */
export async function callerActionProblem(
  claimId: string,
  input: { type: string; status?: string }
): Promise<string | null> {
  const current = await officeActionOf(claimId);
  const open = current && current.status !== 'done' ? current : null;
  if (open && !CALL_ACTION_TYPES.includes(open.type))
    return 'The open action on this case is not a pension office call. Please ask a case manager to change it.';
  if (!CALLER_ACTION_TYPES.includes(input.type) && input.type !== open?.type)
    return 'Your role can plan calls to the pension office only (status enquiry or follow-up).';
  if (input.status === 'done') return 'Log the call to complete it.';
  return null;
}
