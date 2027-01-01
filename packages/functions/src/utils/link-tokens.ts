import { and, eq, lt, sql } from 'drizzle-orm';
import { db } from './db';
import {
  auditLogs,
  lawFirmMembers,
  usedLinkTokens,
  users,
} from '../drizzle/schema/shared';
import { summitfxOperators } from '../drizzle/schema/summitfx';
import { AuthService } from './auth';
import { whenTableExists } from './missing-table';

export const LINK_ALREADY_USED = 'This link has already been used';

/**
 * Checks a sign-in or e-mail verification link and uses it up: a link
 * works once (tester run 21 Dec 2026, 3.4 — it could be used again for
 * its 15 minutes). Throws 'Invalid or expired magic link' for a bad or
 * expired token, a token without an id (issued before this change) and
 * LINK_ALREADY_USED for a second use. A link sent before its owner was
 * removed from the law firm or invited again counts as invalid.
 */
export async function consumeMagicLinkToken(
  token: string
): Promise<{ email: string }> {
  const { email, jti, iat, exp } = AuthService.verifyMagicLinkToken(token);
  if (
    !jti ||
    (await membershipChangedSince(email, iat)) ||
    (await operatorChangedSince(email, iat))
  )
    throw new Error('Invalid or expired magic link');
  const taken = await db
    .insert(usedLinkTokens)
    .values({ jti, expiresAt: new Date(exp * 1000) })
    .onConflictDoNothing()
    .returning({ jti: usedLinkTokens.jti });
  if (taken.length === 0) throw new Error(LINK_ALREADY_USED);
  // Rows of expired links are no longer needed.
  await db
    .delete(usedLinkTokens)
    .where(lt(usedLinkTokens.expiresAt, sql`now() - interval '1 day'`))
    .catch(() => undefined);
  return { email };
}

/**
 * The owner was removed from the law firm, or invited (again), after the
 * link was issued. The audit log has the time: the membership row also
 * changes with the rights and the first sign-in.
 */
async function membershipChangedSince(
  email: string,
  iat: number
): Promise<boolean> {
  const [member] = await db
    .select({ userId: lawFirmMembers.userId, firmId: lawFirmMembers.lawFirmId })
    .from(lawFirmMembers)
    .innerJoin(users, eq(users.id, lawFirmMembers.userId))
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  if (!member) return false;
  const at = (action: string) =>
    sql<
      string | null
    >`max(${auditLogs.createdAt}) filter (where ${auditLogs.action} = ${action})`;
  const [row] = await db
    .select({
      removed: at('law_firm_member_removed'),
      invited: at('law_firm_member_invited'),
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resource, 'law_firm'),
        eq(auditLogs.resourceId, member.firmId),
        sql`${auditLogs.details} ->> 'memberUserId' = ${member.userId}`
      )
    );
  const removed = row?.removed ? Date.parse(row.removed) : 0;
  const invited = row?.invited ? Date.parse(row.invited) : 0;
  // `iat` has whole seconds: the invitation's own link carries the second
  // the invitation was recorded in.
  return (
    invited >= (iat + 1) * 1000 || (removed > invited && removed >= iat * 1000)
  );
}

/** The same for the payment provider's operator (services/summitfx-portal). */
async function operatorChangedSince(
  email: string,
  iat: number
): Promise<boolean> {
  const [row] = await whenTableExists<
    { invitedAt: Date; removedAt: Date | null }[]
  >(
    () =>
      db
        .select({
          invitedAt: summitfxOperators.invitedAt,
          removedAt: summitfxOperators.removedAt,
        })
        .from(summitfxOperators)
        .innerJoin(users, eq(users.id, summitfxOperators.userId))
        .where(eq(users.email, email.trim().toLowerCase()))
        .limit(1),
    []
  );
  if (!row) return false;
  return (
    row.invitedAt.getTime() >= (iat + 1) * 1000 ||
    (!!row.removedAt && row.removedAt.getTime() >= iat * 1000)
  );
}
