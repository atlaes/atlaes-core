import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from './db';
import {
  lawFirmMembers,
  usedLinkTokens,
  users,
} from '../drizzle/schema/shared';
import { AuthService } from './auth';

export const LINK_ALREADY_USED = 'This link has already been used';

/**
 * Checks a sign-in or e-mail verification link and uses it up: a link
 * works once (tester run 21 Dec 2026, 3.4 — it could be used again for
 * its 15 minutes). Throws 'Invalid or expired magic link' for a bad or
 * expired token, a token without an id (issued before this change) and
 * LINK_ALREADY_USED for a second use. A link sent before its owner was
 * removed from the law firm counts as invalid.
 */
export async function consumeMagicLinkToken(
  token: string
): Promise<{ email: string }> {
  const { email, jti, iat, exp } = AuthService.verifyMagicLinkToken(token);
  if (!jti || (await removedFromFirmSince(email, iat)))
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

/** Removing a member is the last change to the membership row. */
async function removedFromFirmSince(
  email: string,
  iat: number
): Promise<boolean> {
  const [row] = await db
    .select({ id: lawFirmMembers.id })
    .from(lawFirmMembers)
    .innerJoin(users, eq(users.id, lawFirmMembers.userId))
    .where(
      and(
        eq(users.email, email.trim().toLowerCase()),
        eq(lawFirmMembers.active, false),
        gte(lawFirmMembers.updatedAt, new Date(iat * 1000))
      )
    )
    .limit(1);
  return !!row;
}
