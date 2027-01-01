/**
 * The one gate of "View as customer" (services/customer-view.ts), mounted
 * before every route (index.ts). A request with the staff view's access
 *  - is refused unless it is a GET on the list below, so every write and
 *    every route added later is closed without doing anything there;
 *  - reads as the client of that one claim: other claims are not found
 *    (utils/customer-view-context.ts) and an answer naming one is refused;
 *  - runs on a database connection that cannot write;
 *  - gets file links under the staff member's name (utils/file-link.ts),
 *    which end after ten minutes and are checked again when opened;
 *  - gets account numbers by their ending only, and of a closed case what
 *    services/closed-cases.ts leaves to this person.
 *
 * To open a new client screen to the view: add its read route to READS.
 */

import type { Context, Next } from 'hono';
import { can } from '../utils/staff-roles';
import {
  BANK_DETAILS_ONLY,
  withCustomerView,
} from '../utils/customer-view-context';
import { withFileAudience } from '../utils/file-link';
import { logger, toErrorMeta } from '../utils/logger';
import {
  maskAccounts,
  redactClaims,
  restrictedClaims,
  type JsonValue,
} from '../services/closed-cases';
import {
  CustomerViewError,
  CustomerViewService,
  TOKEN_PREFIX,
  type CheckedView,
} from '../services/customer-view';

declare module 'hono' {
  interface ContextVariableMap {
    /** Set for a checked staff view; `user` is then the client. */
    customerView: { claimId: string };
  }
}

const ID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const RELEASE = `/api/account/payout/release/${ID}`;
const re = (path: string) => new RegExp(`^${path}$`);

/** The reads of the client site. A group is the claim's id, which must match. */
const READS: RegExp[] = [
  `/api/auth/me`,
  `/api/claims`,
  `/api/claims/(${ID})(?:/documents|/steps|/validate|/intake-checks|/prefill|/forms/a1002|/identity/questions)?`,
  `/api/account/(?:case|updates|documents)`,
  // "Sign again"; its service finds requests of the viewed claim only.
  `/api/account/signing/${ID}`,
  // The Kontenklärung, and what became of earlier ones; likewise.
  `/api/account/clarification/(?:${ID}|results)`,
  // The V0800 questionnaire; likewise.
  `/api/account/child-raising/${ID}`,
  // The forms and the guide are PDFs, see APPLICATION_PDF.
  `/api/account/originals/(${ID})(?:/forms|/guide)?`,
  `/api/account/other-refunds/(${ID})`,
  `/api/account/friend-referral`,
  `/api/account/payout`,
  `/api/account/payout/decision/${ID}/document`,
  `${RELEASE}/(?:options|ze|transfer-receipt|documents)`,
  `${RELEASE}/documents/(?:decision|summary|confirmation)`,
].map(re);

const SIGNATURE = re(`/api/signatures/(${ID})`);
/** Application documents of the client: closed with the case. */
const APPLICATION_PDF = re(
  `/api/(?:claims/${ID}/forms/a1002|account/originals/${ID}/forms)`
);
/** The guide is the same for every client. */
const GUIDE = re(`/api/account/originals/${ID}/guide`);
/** The only reads above that are not JSON. */
const isPdf = (path: string) => APPLICATION_PDF.test(path) || GUIDE.test(path);

/** Files with the client's full account number: "Show bank details" only. */
const WITH_ACCOUNT = re(
  `${RELEASE}/(?:ze\\.pdf|ze-draft\\.pdf|documents\\.zip|documents/instruction)`
);

/**
 * The payment summary, or the bank's own document, which can show the full
 * number. Which one depends on what is on file, not on the query, so it is
 * decided by the file: in `clientReceiptUrl`, and again in `serve`.
 */
const RECEIPT = re(`${RELEASE}/transfer-receipt`);

const TEXTS = {
  read_only:
    'You are looking at this account as staff. Nothing can be changed or sent from here.',
  not_shown: 'This is not part of the staff view.',
  bank_details: BANK_DETAILS_ONLY.error,
  closed: 'This case is closed, so this file is restricted.',
} as const;

const refuse = (c: Context, why: keyof typeof TEXTS) =>
  c.json({ success: false, error: TEXTS[why], code: `staff_view_${why}` }, 403);

/** Whether this request may run, or why not. */
async function refusal(
  c: Context,
  view: CheckedView
): Promise<keyof typeof TEXTS | null> {
  const { method, path } = c.req;
  if (method !== 'GET') return 'read_only';
  if (WITH_ACCOUNT.test(path)) return 'bank_details';
  const signature = SIGNATURE.exec(path)?.[1];
  if (signature)
    return (await CustomerViewService.isClaimSignature(view.claimId, signature))
      ? null
      : 'not_shown';
  const read = READS.map((r) => r.exec(path)).find(Boolean);
  if (!read) return 'not_shown';
  return read[1] && read[1].toLowerCase() !== view.claimId ? 'not_shown' : null;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Second line of defence: an answer about any other claim. */
export function namesOtherClaim(body: unknown, claimId: string): boolean {
  const other = (id: unknown) => typeof id === 'string' && id !== claimId;
  if (isObject(body)) {
    const own = [
      body.claim,
      ...(Array.isArray(body.claims) ? body.claims : []),
    ];
    if (own.some((x) => isObject(x) && other(x.id))) return true;
  }
  const walk = (v: unknown): boolean =>
    Array.isArray(v)
      ? v.some(walk)
      : isObject(v) &&
        (other(v.claimId) || Object.values(v).some((x) => walk(x)));
  return walk(body);
}

async function serve(
  c: Context,
  next: Next,
  view: CheckedView
): Promise<Response | void> {
  const { claimId, viewer } = view;
  const restricted =
    !can(viewer.role, 'closed_cases.manage') &&
    (await restrictedClaims([claimId])).size > 0;
  if (restricted && APPLICATION_PDF.test(c.req.path))
    return refuse(c, 'closed');

  c.set('customerView', { claimId });
  c.set('user', { ...view.client, role: 'user' });
  await withCustomerView({ claimId, viewerId: viewer.id }, () =>
    withFileAudience(
      { kind: 'staff', userId: viewer.id, staffRole: viewer.role, claimId },
      () => next()
    )
  );

  const { status, headers: before } = c.res;
  const headers = new Headers(before);
  headers.set('Cache-Control', 'private, no-store');
  headers.delete('content-length');
  const replace = (body: BodyInit | null) => {
    c.res = undefined;
    c.res = new Response(body, { status, headers });
  };
  if (!before.get('content-type')?.includes('application/json')) {
    if (status === 200 && isPdf(c.req.path)) return replace(c.res.body);
    c.res = undefined;
    c.res =
      status >= 400
        ? new Response(
            JSON.stringify({ success: false, error: 'Request failed' }),
            { status, headers: { 'Content-Type': 'application/json' } }
          )
        : refuse(c, 'not_shown');
    return;
  }
  const body = (await c.res.json()) as JsonValue;
  if (namesOtherClaim(body, claimId)) {
    logger.error('Staff view: an answer named another claim', {
      path: c.req.path,
      customerViewId: view.id,
    });
    c.res = undefined;
    c.res = refuse(c, 'not_shown');
    return;
  }
  const shown = restricted
    ? await redactClaims(body, [claimId])
    : await maskAccounts(body, claimId);
  // Its link was taken out: a bank document got past clientReceiptUrl.
  if (
    status === 200 &&
    RECEIPT.test(c.req.path) &&
    !(shown as { url?: unknown }).url
  ) {
    c.res = undefined;
    c.res = refuse(c, 'bank_details');
    return;
  }
  replace(JSON.stringify(shown));
}

export const customerViewGate = async (c: Context, next: Next) => {
  const header = c.req.header('Authorization') ?? '';
  if (!header.includes(TOKEN_PREFIX)) return next();
  let view: CheckedView;
  try {
    view = await CustomerViewService.authorise(
      header.replace(/^Bearer\s+/i, '').trim()
    );
  } catch (error) {
    if (error instanceof CustomerViewError)
      return c.json(
        { success: false, error: error.message, code: 'staff_view_ended' },
        401
      );
    logger.error('Staff view check failed', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Please try again in a moment.' },
      503
    );
  }
  const why = await refusal(c, view);
  if (why) return refuse(c, why);
  return serve(c, next, view);
};
