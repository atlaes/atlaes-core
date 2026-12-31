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
 * it back on the list. Closing the claim ends that at once.
 *
 * Staff tasks: the caller reaches the calls assigned to them and those
 * nobody owns, so that no requested call is lost; the service
 * (services/staff-tasks) leaves out and refuses every other task. A task
 * alone does not open its claim in the client-updates routes; the call
 * screen (/api/admin/office-calls) shows the call side of a claim for every
 * call on the caller's own list, tasks included.
 */

import type { Context } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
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

const TASKS = '/api/admin/staff-tasks';
const TASK_ROUTES: [method: string, path: RegExp][] = [
  ['GET', new RegExp(`^${TASKS}$`)],
  ['GET', new RegExp(`^${TASKS}/([^/]+)$`)],
  ['POST', new RegExp(`^${TASKS}/([^/]+)/(?:close|due-date)$`)],
];

/** Home: their own tasks only (services/staff-tasks/queue.ts). */
const HOME_ROUTES = [
  'GET /api/admin/staff-home/my-work',
  'POST /api/admin/staff-home/visit',
];

/** The call screen (services/office-calls): the case is checked below. */
const CALLS = '/api/admin/office-calls';
const CALL_ROUTES: [method: string, path: RegExp][] = [
  ['GET', new RegExp(`^${CALLS}/claims/([^/]+)(?:/suggestion)?$`)],
  ['POST', new RegExp(`^${CALLS}/claims/([^/]+)/calls$`)],
];

const OFFICES = '/api/admin/pension-offices';

async function mayOpenCall(c: Context): Promise<boolean> {
  const { method, path } = c.req;
  for (const [m, re] of CALL_ROUTES) {
    const claimId = m === method ? re.exec(path)?.[1] : undefined;
    if (!claimId) continue;
    if (!isUuid(claimId)) return false;
    const { OfficeCallsService } = await import('../services/office-calls');
    return OfficeCallsService.openToCaller(claimId, {
      id: c.get('user').id,
      role: 'caller',
    });
  }
  return false;
}

export async function callerMayUse(c: Context): Promise<boolean> {
  const { method, path } = c.req;
  if (HOME_ROUTES.includes(`${method} ${path}`)) return true;
  if (method === 'GET' && path === '/api/admin/follow-ups')
    return (c.req.query('list') ?? 'office') === 'office';
  if (method === 'GET' && path === '/api/admin/follow-ups/counts') return true;
  if (method === 'GET' && path === `${CALLS}/queue`) return true;
  if (path.startsWith(`${CALLS}/`)) return mayOpenCall(c);
  // Shared by all cases: no client data. Adding one is a manager's.
  if (method === 'GET' && path === OFFICES) return true;
  if (method === 'PATCH' && path.startsWith(`${OFFICES}/`)) return true;
  if (path.startsWith(TASKS))
    return TASK_ROUTES.some(([m, re]) => {
      const match = m === method ? re.exec(path) : null;
      return !!match && (match[1] === undefined || isUuid(match[1]));
    });

  for (const [m, re] of CLAIM_ROUTES) {
    const claimId = m === method ? re.exec(path)?.[1] : undefined;
    if (!claimId) continue;
    if (!isUuid(claimId)) return false;
    // Loaded on use: the service pulls in most of the claim code.
    const { FollowUpsService } = await import('../services/follow-ups');
    return (
      (await FollowUpsService.onOfficeList(claimId, c.get('user').id)) ||
      (await justCompletedCall(claimId, c.get('user').id))
    );
  }
  return false;
}

const COMPLETED_CALL_MS = 24 * 60 * 60 * 1000;

/** No call follows on these; `withdrawn` is not set by the admin today. */
const CLOSED_STATUSES = ['completed', 'rejected', 'withdrawn'];

async function officeCase(
  claimId: string
): Promise<{ action: NextOfficeAction | null; closed: boolean }> {
  const [row] = await db
    .select({ action: claimCase.nextOfficeAction, status: claimCase.status })
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  return {
    action: row?.action ?? null,
    closed: CLOSED_STATUSES.includes(row?.status ?? ''),
  };
}

/** This person's own call completed the office action, and none follows. */
async function justCompletedCall(
  claimId: string,
  userId: string
): Promise<boolean> {
  const { action, closed } = await officeCase(claimId);
  if (closed) return false;
  // The action itself, or a call planned beside a written reminder.
  const contactIds = [action, action?.plannedCall].flatMap((a) =>
    a?.status === 'done' &&
    a.contactLogId &&
    a.completedAt &&
    Date.now() - Date.parse(a.completedAt) <= COMPLETED_CALL_MS
      ? [a.contactLogId]
      : []
  );
  if (!contactIds.length) return false;
  const [own] = await db
    .select({ id: clientContactLog.id })
    .from(clientContactLog)
    .where(
      and(
        inArray(clientContactLog.id, contactIds),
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
  summaryEn?: string | null;
}): string | null {
  if (!CALLER_CONTACT_TYPES.includes(input.type))
    return 'Your role can log a call to the pension office or an unsuccessful attempt. Please ask a case manager to record anything else.';
  if (input.customerAction?.trim() || input.updateWarranted)
    return 'Your role cannot set a client task or prepare an e-mail to the client. Put it in the outcome and tell the case manager.';
  // Offered to the text of the next client update.
  if (input.summaryEn?.trim())
    return 'Your role cannot write to the client. Log the call under DRV calls and use "For the client update" there.';
  return null;
}

/** Why the caller may not set this office action, or null. */
export async function callerActionProblem(
  claimId: string,
  input: { type: string; status?: string; reason?: string | null }
): Promise<string | null> {
  const { action: current } = await officeCase(claimId);
  const open = current && current.status !== 'done' ? current : null;
  // A call can be planned beside a written reminder, which stays open.
  const reminder = open?.type === 'written_reminder_review';
  // One planned before stays theirs when a review takes the reminder's place.
  const call = current?.plannedCall;
  const planned =
    !!open &&
    !CALL_ACTION_TYPES.includes(open.type) &&
    !!call &&
    call.status !== 'done';
  if (planned && input.status === 'done' && input.type === call.type)
    return input.reason?.trim()
      ? null
      : 'Log the call to complete it, or give the reason why it is no longer needed.';
  if (open && !reminder && !planned && !CALL_ACTION_TYPES.includes(open.type))
    return 'The open action on this case is not a pension office call. Please ask a case manager to change it.';
  if (
    !CALLER_ACTION_TYPES.includes(input.type) &&
    (reminder || planned || input.type !== open?.type)
  )
    return 'Your role can plan calls to the pension office only (status enquiry or follow-up).';
  if (input.status === 'done') return 'Log the call to complete it.';
  return null;
}

const CALL_LABELS: Record<string, string> = {
  status_enquiry: 'Ask the pension office for the status',
  follow_up: 'Follow up with the pension office',
  confirm_receipt_new_office:
    'Confirm that the new office has received the application',
};

/**
 * The label of an office action is shown in the client's account ("What we
 * are doing next"), so the caller's own words go into the internal reason.
 */
export async function callerActionInput<
  T extends { type: string; label: string; reason?: string | null },
>(claimId: string, input: T): Promise<T> {
  const { action } = await officeCase(claimId);
  const kept = [action, action?.plannedCall].some(
    (a) => a?.type === input.type && a.label === input.label
  );
  // A type without a label of its own must not let the caller's words pass.
  const label = CALL_LABELS[input.type] ?? CALL_LABELS.follow_up;
  if (kept || label === input.label) return input;
  return {
    ...input,
    label,
    reason: [input.label, input.reason?.trim()].filter(Boolean).join(': '),
  };
}
