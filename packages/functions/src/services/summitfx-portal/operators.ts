/**
 * Who may use the payment portal (launch task 114). A manager invites and
 * removes; the link, the two-factor sign-in and the end of a session are the
 * platform's own (services/totp, utils/link-tokens, middleware/auth).
 */

import { and, asc, eq } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import {
  summitfxOperators,
  type SummitfxOperator,
} from '../../drizzle/schema/summitfx';
import { isNamedAdmin } from '../../utils/admin-allowlist';
import { AuthService } from '../../utils/auth';
import { db } from '../../utils/db';
import { env } from '../../utils/env';
import { logger, toErrorMeta } from '../../utils/logger';
import { sendPaymentPortalEmail } from '../email';
import { PayoutFlowError } from '../payout-flow';
import { TotpService } from '../totp/service';
import { UserService } from '../user';

export interface OperatorView {
  id: string;
  email: string;
  name: string;
  active: boolean;
  invitedAt: string;
}

export async function listOperators(): Promise<OperatorView[]> {
  const rows = await db
    .select({
      o: summitfxOperators,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(summitfxOperators)
    .innerJoin(users, eq(users.id, summitfxOperators.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .orderBy(asc(summitfxOperators.createdAt));
  return rows.map(({ o, email, firstName, lastName }) => ({
    id: o.id,
    email,
    name: [firstName, lastName].filter(Boolean).join(' '),
    active: o.active,
    invitedAt: o.invitedAt.toISOString(),
  }));
}

/** Read on every request of the portal: a removal counts at once. */
export async function isActiveOperator(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: summitfxOperators.id })
    .from(summitfxOperators)
    .where(
      and(
        eq(summitfxOperators.userId, userId),
        eq(summitfxOperators.active, true)
      )
    );
  return !!row;
}

export interface InvitationResult {
  id: string;
  /** False: access is set up, but the mail did not go out. */
  mailSent: boolean;
  magicLinkUrl?: string;
}

/** The mail with a fresh sign-in link; says whether it went out. */
async function mailInvitation(
  id: string,
  email: string
): Promise<InvitationResult> {
  const token = AuthService.generateMagicLinkToken(email);
  const magicLinkUrl = `${AuthService.generateMagicLinkUrl(
    token,
    env.ADMIN_URL
  )}&redirect=${encodeURIComponent('/summitfx')}`;
  const mailSent = await sendPaymentPortalEmail(email, {
    magicLinkUrl,
    invitation: true,
  }).catch((error: unknown) => {
    logger.error('Payment portal invitation not sent', toErrorMeta(error));
    return false;
  });
  return {
    id,
    mailSent,
    ...(env.NODE_ENV === 'development' || env.NODE_ENV === 'test'
      ? { magicLinkUrl }
      : {}),
  };
}

async function activeOperatorRow(
  operatorId: string
): Promise<{ id: string; userId: string; email: string }> {
  const [row] = await db
    .select({
      id: summitfxOperators.id,
      userId: summitfxOperators.userId,
      email: users.email,
    })
    .from(summitfxOperators)
    .innerJoin(users, eq(users.id, summitfxOperators.userId))
    .where(
      and(
        eq(summitfxOperators.id, operatorId),
        eq(summitfxOperators.active, true)
      )
    );
  if (!row) throw new PayoutFlowError('Operator not found', 404);
  return row as { id: string; userId: string; email: string };
}

/** The invitation once more, e.g. after a mail that failed. */
export async function sendInvitationAgain(
  operatorId: string,
  managerId: string
): Promise<InvitationResult> {
  const row = await activeOperatorRow(operatorId);
  await db.transaction(async (tx: any) => {
    await tx
      .update(summitfxOperators)
      .set({ invitedBy: managerId, invitedAt: new Date() })
      .where(eq(summitfxOperators.id, row.id));
    await tx.insert(auditLogs).values({
      userId: managerId,
      action: 'summitfx_operator_invited',
      resource: 'summitfx_portal',
      resourceId: row.id,
      details: { operatorUserId: row.userId, email: row.email, again: true },
    });
  });
  return mailInvitation(row.id, row.email);
}

/**
 * Lost authenticator: the platform's own reset, and the operator is signed
 * out, since the device may be in other hands. They set up a new one at the
 * next sign-in.
 */
export async function resetAuthenticator(
  operatorId: string,
  managerId: string,
  ip: string | null
): Promise<{ reset: boolean }> {
  const row = await activeOperatorRow(operatorId);
  const reset = await TotpService.reset(row.userId, managerId, ip);
  await db.transaction(async (tx: any) => {
    const now = new Date();
    await tx
      .update(users)
      .set({ sessionsRevokedAt: now, updatedAt: now })
      .where(eq(users.id, row.userId));
    await tx.insert(auditLogs).values({
      userId: managerId,
      action: 'summitfx_operator_authenticator_reset',
      resource: 'summitfx_portal',
      resourceId: row.id,
      details: { operatorUserId: row.userId, reset },
    });
  });
  return { reset };
}

/** Invites, or sends an operator a new invitation. */
export async function inviteOperator(
  input: { email: string; firstName: string; lastName: string },
  managerId: string
): Promise<InvitationResult> {
  const email = input.email.trim().toLowerCase();
  let user = await UserService.findByEmail(email);
  // One account, one job: nobody releases and dispatches the same payment.
  if (
    isNamedAdmin(email) ||
    user?.role === 'admin' ||
    user?.role === 'law_firm'
  )
    throw new PayoutFlowError(
      'This address belongs to a staff or law-firm account. Use another address for the payment portal.',
      409
    );
  if (user) {
    const [claim] = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.userId, user.id))
      .limit(1);
    if (claim)
      throw new PayoutFlowError(
        'This address belongs to a client. Use another address for the payment portal.',
        409
      );
  }
  user ??= await UserService.createUser({
    email,
    password: '',
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    skipPasswordHash: true,
  });
  const userId = user.id;
  const row: SummitfxOperator = await db.transaction(async (tx: any) => {
    await tx
      .update(users)
      .set({ role: 'payment_operator', updatedAt: new Date() })
      .where(eq(users.id, userId));
    const now = new Date();
    const [saved] = await tx
      .insert(summitfxOperators)
      .values({ userId, invitedBy: managerId, invitedAt: now })
      .onConflictDoUpdate({
        target: summitfxOperators.userId,
        set: {
          active: true,
          invitedBy: managerId,
          invitedAt: now,
          removedAt: null,
          removedBy: null,
        },
      })
      .returning();
    await tx.insert(auditLogs).values({
      userId: managerId,
      action: 'summitfx_operator_invited',
      resource: 'summitfx_portal',
      resourceId: saved.id,
      details: { operatorUserId: userId, email },
    });
    return saved;
  });
  return mailInvitation(row.id, email);
}

/** Ends the access, the sessions and every link sent before. */
export async function removeOperator(
  operatorId: string,
  managerId: string
): Promise<boolean> {
  return db.transaction(async (tx: any) => {
    const now = new Date();
    const [row] = await tx
      .update(summitfxOperators)
      .set({ active: false, removedAt: now, removedBy: managerId })
      .where(
        and(
          eq(summitfxOperators.id, operatorId),
          eq(summitfxOperators.active, true)
        )
      )
      .returning();
    if (!row) return false;
    await tx
      .update(users)
      .set({ role: 'user', sessionsRevokedAt: now, updatedAt: now })
      .where(and(eq(users.id, row.userId), eq(users.role, 'payment_operator')));
    await tx.insert(auditLogs).values({
      userId: managerId,
      action: 'summitfx_operator_removed',
      resource: 'summitfx_portal',
      resourceId: operatorId,
      details: { operatorUserId: row.userId },
    });
    return true;
  });
}
