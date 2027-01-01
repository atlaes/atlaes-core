/**
 * Closed cases on the admin API for staff without `closed_cases.manage`
 * (rules: services/closed-cases.ts). Runs inside requireRole, so it covers
 * every admin route, new ones included:
 *  - changing a closed claim is refused, except the follow-up work below;
 *  - the application documents are refused;
 *  - whatever else is answered has the account data and the links to
 *    restricted files taken out.
 */

import type { Context, Next } from 'hono';
import { and, eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { db } from '../utils/db';
import { claimCorrespondence } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { officeComplaints } from '../drizzle/schema/complaints';
import { internalReviews } from '../drizzle/schema/internal-reviews';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutCustomerInputs, payoutReleases } from '../drizzle/schema/payout';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { invoices } from '../drizzle/schema/payout-queue';
import { privacyRequests } from '../drizzle/schema/privacy';
import { serviceChecks } from '../drizzle/schema/service-checks';
import { documents } from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import {
  classifyFile,
  redactClaims,
  redactEntries,
  restrictedClaims,
  type JsonValue,
} from '../services/closed-cases';
import { whenTableExists } from '../utils/missing-table';
import { isUuid } from './validate-uuid';

type WithClaim = PgTable & { id: PgColumn; claimId: PgColumn };

/** Admin routes that name something of a claim instead of the claim. */
const BY_RECORD: [RegExp, WithClaim][] = [
  [/^\/api\/admin\/payouts?\/releases\/([^/]+)/, payoutReleases],
  [/^\/api\/admin\/payout\/customer-inputs\/([^/]+)/, payoutCustomerInputs],
  [/^\/api\/admin\/payout\/tasks\/([^/]+)/, payoutTasks],
  [/^\/api\/admin\/payouts\/invoices\/([^/]+)/, invoices],
  [/^\/api\/admin\/client-updates\/tasks\/([^/]+)/, clientUpdateTasks],
  [/^\/api\/admin\/client-updates\/contacts\/([^/]+)/, clientContactLog],
  [/^\/api\/admin\/letters\/([^/]+)/, lawFirmLetters],
  [/^\/api\/admin\/rejections\/letters\/([^/]+)/, lawFirmLetters],
  [/^\/api\/admin\/rejections\/([^/]+)/, drvRejections],
  [/^\/api\/admin\/complaints\/([^/]+)/, officeComplaints],
  [/^\/api\/admin\/objections\/([^/]+)/, drvRejections],
  [/^\/api\/admin\/staff-tasks\/([^/]+)/, staffTasks],
  [/^\/api\/admin\/internal-reviews\/([^/]+)/, internalReviews],
  [/^\/api\/admin\/privacy\/requests\/([^/]+)/, privacyRequests],
  [/^\/api\/admin\/client-requests\/([^/]+)/, clientRequests],
  [/^\/api\/admin\/service-checks\/([^/]+)/, serviceChecks],
];

/** Ids in lower case, as the database returns them. */
export async function claimOfPath(path: string): Promise<string | null> {
  const direct = /\/(?:claims|outstanding)\/([^/]+)/.exec(path)?.[1];
  if (direct && isUuid(direct)) return direct.toLowerCase();
  for (const [re, table] of BY_RECORD) {
    const id = re.exec(path)?.[1];
    if (!id || !isUuid(id)) continue;
    // Between a deploy and its migration there is no such record yet.
    const [row] = await whenTableExists<{ claimId: unknown }[]>(
      () =>
        db
          .select({ claimId: table.claimId })
          .from(table as PgTable)
          .where(eq(table.id, id))
          .limit(1),
      []
    );
    return (row?.claimId as string | null | undefined) ?? null;
  }
  return null;
}

type Body = { [key: string]: unknown };

/**
 * The JSON body of a write. The routes parse JSON whatever the content type
 * says, so only `multipart/…` counts as an upload here: it is left unread
 * for its route, which then cannot read it as JSON either. Everything else
 * is read as bytes, which Hono keeps for the route in any form.
 */
async function jsonBody(c: Context): Promise<Body> {
  const { req } = c;
  if (['GET', 'HEAD'].includes(req.method)) return {};
  const [mediaType] = (req.header('content-type') ?? '').split(';');
  if (/^\s*multipart\//i.test(mediaType)) {
    const refuse = (): Promise<never> =>
      Promise.reject(new SyntaxError('An upload is not JSON'));
    req.json = refuse;
    req.text = refuse;
    return {};
  }
  try {
    const body = JSON.parse(new TextDecoder().decode(await req.arrayBuffer()));
    return body && typeof body === 'object' ? (body as Body) : {};
  } catch {
    return {};
  }
}

/**
 * Every claim a request is about: the one of the path (or of the record the
 * path names, BY_RECORD) and a `claimId` in the body. A new route that names
 * a claim another way belongs in one of the two.
 */
async function claimsOfRequest(c: Context, body: Body): Promise<string[]> {
  const ids = [await claimOfPath(c.req.path)];
  if (typeof body.claimId === 'string' && isUuid(body.claimId))
    ids.push(body.claimId.toLowerCase());
  return [...new Set(ids.filter((id): id is string => !!id))];
}

const ID = '[^/]+';
const CLAIM = `/api/admin/claims/${ID}`;
const UPDATES = '/api/admin/client-updates';
const PAYOUT = '/api/admin/payout';

/**
 * Follow-up on a closed claim: notes, contact with the client or the
 * office, and late reports about a payment (ch. 02 "separate follow-up or
 * privacy enquiry", ch. 09 payment problems).
 */
const FOLLOW_UP: RegExp[] = [
  `POST ${CLAIM}/notes`,
  `POST ${UPDATES}/claims/${ID}/(contacts|messages|promise-settled)`,
  `PUT ${UPDATES}/claims/${ID}/office-action`,
  `PATCH ${UPDATES}/contacts/${ID}`,
  `PATCH ${UPDATES}/tasks/${ID}`,
  `POST ${UPDATES}/tasks/${ID}/(confirm-dates|send|complete|discard)`,
  `PUT ${PAYOUT}/claims/${ID}/(contact-pause|review-opt-out)`,
  `PUT /api/admin/contact-history/claims/${ID}/opt-out`,
  `POST ${PAYOUT}/claims/${ID}/releases/${ID}/(receipt|follow-up)`,
  `POST ${PAYOUT}/(tasks|customer-inputs)/${ID}/resolve`,
  `POST ${PAYOUT}/outstanding/${ID}/follow-up`,
  // SummitFX waits for the answer; the payment itself is not changed.
  `POST /api/admin/summitfx/claims/${ID}/questions/${ID}/answer`,
  `POST /api/admin/letters/${ID}/(assign|dismiss|complete|read|duplicate|outside)`,
  `POST /api/admin/letters/${ID}/outside/(acknowledge|reverse)`,
  // What a late letter says, and that somebody read the German original.
  `POST /api/admin/letters/${ID}/(facts|original-checked|translate)`,
  // The actions that follow from it. Asking the client is another route.
  `POST /api/admin/letters/${ID}/actions(/(review|links|office))?`,
  `(PATCH|POST) /api/admin/letters/${ID}/actions/${ID}(/(settle|reopen))?`,
  // A late letter of the pension office, and checking what came in.
  `POST ${CLAIM}/drv-letters`,
  `POST ${CLAIM}/client-files/${ID}/reviewed`,
  // Staff tasks are the follow-up work itself: a call, a client update or
  // a general task on a closed claim can be added and worked.
  `POST /api/admin/staff-tasks`,
  `POST /api/admin/staff-tasks/${ID}/(assign|due-date|priority|hard-deadline|edit|close|reopen)`,
  // The result of such a call, and who to ask for at the office.
  `POST /api/admin/office-calls/claims/${ID}/(calls|contacts)`,
  // Looking at the client's account changes nothing either; what it shows of
  // a closed case is limited in middleware/customer-view.ts.
  `POST /api/admin/customer-views/claims/${ID}`,
  // Internal advice changes nothing on the claim.
  `POST /api/admin/internal-reviews/claims/${ID}/(requests|decisions)`,
  `POST /api/admin/internal-reviews/${ID}/(answer|corrections)`,
  // The explanation of a rejection; deciding on one takes a manager.
  `(POST|PUT) /api/admin/rejections/${ID}/message(/send|/delivery)?`,
  // A check of another pension goes on after the refund is closed.
  `POST /api/admin/service-checks/claims/${ID}`,
  `POST /api/admin/service-checks/${ID}/(files|findings|steps|notes|link|close)`,
  // A privacy request is recorded beside the claim, whatever its state.
  `POST /api/admin/privacy/requests`,
  `POST /api/admin/privacy/requests/${ID}/notes`,
  // A conflict about who introduced the client; it holds the friend's reward
  // only, which first appears when the claim is complete.
  `POST /api/admin/friend-referrals/claims/${ID}/conflict`,
  // The same for a partner. Deciding on it is another route, for managers.
  `POST /api/admin/partners/claims/${ID}/conflict`,
].map((r) => new RegExp(`^${r}$`));

/** Follow-up on a letter, but this one records a decision on the claim. */
const recordsDecision = (path: string, body: Body) =>
  /^\/api\/admin\/letters\/[^/]+\/complete$/.test(path) &&
  body.action === 'record_decision';

/**
 * For managers whatever the case's state: the routes answer that
 * themselves, as restored access would not help here.
 */
const MANAGERS_ONLY: RegExp[] = [
  `(POST|DELETE) ${CLAIM}/closed-access`,
  `POST ${CLAIM}/withdrawal/not-effective`,
  `POST /api/admin/eligibility-decisions/claims/${ID}/(decisions|reopen)`,
  // The explanation may have closed the claim: a wrong entry is still undone.
  `POST /api/admin/rejections/${ID}/(not-a-rejection|duplicate)`,
].map((r) => new RegExp(`^${r}$`));

/** What the guard lets through to a closed claim; the rest is refused. */
export function changeAllowedOnClosedCase(
  method: string,
  path: string,
  body: Body = {}
): boolean {
  return (
    !recordsDecision(path, body) &&
    [...FOLLOW_UP, ...MANAGERS_ONLY].some((re) => re.test(`${method} ${path}`))
  );
}

/** Reads that are nothing but an application document. */
const APPLICATION_FILES: RegExp[] = [
  `${CLAIM}/package`,
  `/api/admin/review/claims/${ID}/preview-pack`,
  `/api/admin/direct-submission/claims/${ID}/download`,
  `/api/admin/pack-versions/claims/${ID}/${ID}/file`,
].map((r) => new RegExp(`^${r}$`));

/** The one file a download route is about, by its storage key. */
async function requestedFile(path: string): Promise<string | null> {
  const [, claimId, kind, id] =
    /^\/api\/admin\/claims\/([^/]+)\/(documents|correspondence)\/([^/]+)\/download$/.exec(
      path
    ) ?? [];
  if (!claimId || !isUuid(claimId) || !isUuid(id)) return null;
  const [row] =
    kind === 'documents'
      ? await db
          .select({ key: documents.s3Key })
          .from(documents)
          .where(eq(documents.id, id))
      : await db
          .select({ key: documents.s3Key })
          .from(claimCorrespondence)
          .innerJoin(
            documents,
            eq(documents.id, claimCorrespondence.documentId)
          )
          .where(
            and(
              eq(claimCorrespondence.id, id),
              eq(claimCorrespondence.claimId, claimId)
            )
          );
  return row?.key ?? null;
}

function refuse(c: Context, what: string) {
  return c.json(
    {
      success: false,
      error: `This case is closed, so ${what}. Please ask a manager to restore your access to this case.`,
      code: 'closed_case_restricted',
    },
    403
  );
}

export async function closedCaseGuard(
  c: Context,
  next: Next
): Promise<Response | void> {
  const { method, path } = c.req;
  const request = await jsonBody(c);
  const restricted = [
    ...(await restrictedClaims(await claimsOfRequest(c, request))),
  ];

  if (restricted.length) {
    const reads = method === 'GET' || method === 'HEAD';
    if (!reads && !changeAllowedOnClosedCase(method, path, request))
      return refuse(c, 'you can read it but not change it');
    const file = reads ? await requestedFile(path) : null;
    if (
      reads &&
      (APPLICATION_FILES.some((re) => re.test(path)) ||
        (file && !(await classifyFile(file)).open))
    )
      return refuse(c, 'this file is restricted');
  }

  await next();

  if (!c.res.headers.get('content-type')?.includes('application/json')) return;
  const before = await c.res.clone().text();
  if (!before) return;
  const body = JSON.parse(before) as JsonValue;
  const after = JSON.stringify(
    restricted.length
      ? await redactClaims(body, restricted)
      : await redactEntries(body)
  );
  if (after === JSON.stringify(body)) return;
  const headers = new Headers(c.res.headers);
  headers.delete('content-length');
  const { status } = c.res;
  c.res = undefined;
  c.res = new Response(after, { status, headers });
}
