/**
 * "View as customer" (handover v1.2 ch. 02): a staff member opens the client
 * site for one claim, read-only, for a few minutes. This is not a session of
 * the client: the access is a random value of its own kind, kept as a hash
 * in claims.customer_views, and only middleware/customer-view.ts accepts it.
 *
 * Start (admin) → link with a one-time code → the client site changes the
 * code into the access → every request is checked again here.
 */

import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { privilegedSessionEnded } from '../middleware/auth';
import { adminRoleUsable } from '../utils/admin-allowlist';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { can, type StaffRole } from '../utils/staff-roles';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { customerViews } from '../drizzle/schema/customer-views';
import { auditLogs, users } from '../drizzle/schema/shared';
import {
  accountUrl,
  adminCaseUrl,
  ClientUpdatesService,
} from './client-updates';
import { uninvitedCases } from './payout-flow/client-cases';
import { StaffRolesService } from './staff-roles';

/** How long one view lasts. It cannot be extended, only started again. */
export const VIEW_MINUTES = 15;
/** How long the link of a start can be opened, once. */
export const CODE_SECONDS = 60;
/** Never a JWT, so no session check can take it for one. */
export const TOKEN_PREFIX = 'cview_';

export class CustomerViewError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 404 | 409
  ) {
    super(message);
  }
}

const ENDED = 'This staff view has ended. Please start it again from the case.';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

/** What the link leads to on the client site. */
const viewUrl = (code: string) =>
  `${accountUrl().replace(/\/account$/, '')}/staff-view#code=${code}`;

export interface OpenedView {
  token: string;
  expiresAt: string;
  claimId: string;
  /** Where the client site starts. */
  startPath: string;
  /** Back to the case in the admin app. */
  returnUrl: string;
  /** The client has another claim, and their account opens on that one. */
  accountShowsOtherClaim: boolean;
}

export interface CheckedView {
  id: string;
  claimId: string;
  viewer: { id: string; role: StaffRole };
  client: { id: string; email: string; emailVerified: boolean };
}

type ViewRow = typeof customerViews.$inferSelect;

/** Everything that may have changed since the start. */
async function check(row: ViewRow | undefined): Promise<CheckedView> {
  const over = new CustomerViewError(ENDED, 401);
  if (!row?.viewerId || row.endedAt || row.expiresAt <= new Date()) throw over;
  const [viewer] = await db
    .select({ id: users.id, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, row.viewerId))
    .limit(1);
  if (
    !viewer ||
    viewer.role !== 'admin' ||
    !adminRoleUsable(viewer.email) ||
    // Signed out, removed or reset since the start.
    (await privilegedSessionEnded({
      userId: viewer.id,
      role: 'admin',
      iat: Math.floor(row.startedAt.getTime() / 1000),
    }))
  )
    throw over;
  const role = await StaffRolesService.roleOf(viewer);
  if (!can(role, 'customer.view_as')) throw over;
  const client = await clientOf(row.claimId);
  if (!client || client.id !== row.clientUserId) throw over;
  return {
    id: row.id,
    claimId: row.claimId,
    viewer: { id: viewer.id, role },
    client: {
      id: client.id,
      email: client.email,
      emailVerified: client.emailVerified,
    },
  };
}

/**
 * The client of a GPR claim. An account of staff or the firm is none. The
 * case of a payout customer is not shown before the client is invited to it.
 */
async function clientOf(claimId: string) {
  const [row] = await db
    .select({
      claim: {
        id: claimsTable.id,
        payoutOnly: claimsTable.payoutOnly,
        status: claimsTable.status,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
      },
      id: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
      role: users.role,
      deletedAt: users.deletedAt,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (
    !row ||
    row.deletedAt ||
    (row.role ?? 'user') !== 'user' ||
    resolveCaseType(row.claim) !== 'drv_refund'
  )
    return null;
  if ((await uninvitedCases([row.claim])).has(claimId))
    throw new CustomerViewError(
      'The client has not been invited to this case yet, so there is nothing to show.',
      409
    );
  return {
    id: row.id,
    email: row.email,
    emailVerified: !!row.emailVerified,
    status: row.claim.status,
  };
}

export class CustomerViewService {
  /** The route has checked the capability `customer.view_as`. */
  static async start(
    claimId: string,
    viewer: { id: string; ipAddress: string | null }
  ): Promise<{ url: string; expiresAt: string }> {
    const [claim] = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) throw new CustomerViewError('Claim not found', 404);
    const client = await clientOf(claimId);
    if (!client)
      throw new CustomerViewError(
        'This claim has no client account on the pension refund site that could be shown.',
        409
      );
    const code = secret();
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + VIEW_MINUTES * 60_000);
    await db.transaction(async (tx: any) => {
      const [row] = await tx
        .insert(customerViews)
        .values({
          claimId,
          clientUserId: client.id,
          viewerId: viewer.id,
          codeHash: hash(code),
          startedAt,
          expiresAt,
        })
        .returning({ id: customerViews.id });
      // Under the staff member, never under the client.
      await tx.insert(auditLogs).values({
        userId: viewer.id,
        action: 'customer_view_started',
        resource: 'claim',
        resourceId: claimId,
        details: { customerViewId: row.id },
        ipAddress: viewer.ipAddress,
      });
    });
    return { url: viewUrl(code), expiresAt: expiresAt.toISOString() };
  }

  /** The one-time code of the link for the access; works once. */
  static async open(code: string): Promise<OpenedView> {
    const token = TOKEN_PREFIX + secret();
    const now = new Date();
    const [row] = await db
      .update(customerViews)
      .set({ openedAt: now, tokenHash: hash(token) })
      .where(
        and(
          eq(customerViews.codeHash, hash(code)),
          isNull(customerViews.openedAt),
          isNull(customerViews.endedAt),
          gt(
            customerViews.startedAt,
            new Date(now.getTime() - CODE_SECONDS * 1000)
          )
        )
      )
      .returning();
    if (!row)
      throw new CustomerViewError(
        'This link was already used or is too old. Please start the view again from the case.',
        401
      );
    const view = await check(row);
    const client = await clientOf(view.claimId);
    const draft = (client?.status ?? 'draft') === 'draft';
    const own = await ClientUpdatesService.findCaseForUser(view.client.id);
    return {
      token,
      expiresAt: row.expiresAt.toISOString(),
      claimId: view.claimId,
      startPath: draft ? `/claims/${view.claimId}` : '/account',
      returnUrl: adminCaseUrl(view.claimId),
      accountShowsOtherClaim: !!own && own.id !== view.claimId,
    };
  }

  /** The view behind an access, checked again; throws when it is over. */
  static async authorise(token: string): Promise<CheckedView> {
    const [row] = await db
      .select()
      .from(customerViews)
      .where(eq(customerViews.tokenHash, hash(token)))
      .limit(1);
    return check(row);
  }

  /** "Back to the case": over at once. Never an error. */
  static async end(token: string): Promise<void> {
    await db
      .update(customerViews)
      .set({ endedAt: new Date() })
      .where(
        and(
          eq(customerViews.tokenHash, hash(token)),
          isNull(customerViews.endedAt)
        )
      );
  }

  /** The signature drawn in this claim, the only one the view may load. */
  static async isClaimSignature(
    claimId: string,
    signatureId: string
  ): Promise<boolean> {
    const [row] = await db
      .select({ signatureId: claimsTable.signatureId })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    return !!row?.signatureId && row.signatureId === signatureId.toLowerCase();
  }

  /** For managers: who looked at which account and when, newest first. */
  static async log(claimId?: string, limit = 100) {
    const viewer = alias(users, 'viewer');
    return whenTableExists(
      async () => {
        const rows = await db
          .select({
            id: customerViews.id,
            claimId: customerViews.claimId,
            firstName: claimsTable.firstName,
            lastName: claimsTable.lastName,
            viewer: viewer.email,
            startedAt: customerViews.startedAt,
            openedAt: customerViews.openedAt,
            endedAt: customerViews.endedAt,
            expiresAt: customerViews.expiresAt,
          })
          .from(customerViews)
          .innerJoin(claimsTable, eq(claimsTable.id, customerViews.claimId))
          .leftJoin(viewer, eq(viewer.id, customerViews.viewerId))
          .where(claimId ? eq(customerViews.claimId, claimId) : undefined)
          .orderBy(desc(customerViews.startedAt))
          .limit(limit);
        return rows.map(({ firstName, lastName, ...r }) => ({
          ...r,
          client: [firstName, lastName].filter(Boolean).join(' ') || null,
        }));
      },
      [] as {
        id: string;
        claimId: string;
        client: string | null;
        viewer: string | null;
        startedAt: Date;
        openedAt: Date | null;
        endedAt: Date | null;
        expiresAt: Date;
      }[]
    );
  }
}
