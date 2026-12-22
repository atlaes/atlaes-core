import { lt, sql } from 'drizzle-orm';
import { db } from './db';
import { usedLinkTokens } from '../drizzle/schema/shared';
import { AuthService } from './auth';

export const LINK_ALREADY_USED = 'This link has already been used';

/**
 * Checks a sign-in or e-mail verification link and uses it up: a link
 * works once (tester run 21 Dec 2026, 3.4 — it could be used again for
 * its 15 minutes). Throws 'Invalid or expired magic link' for a bad or
 * expired token, a token without an id (issued before this change) and
 * LINK_ALREADY_USED for a second use.
 */
export async function consumeMagicLinkToken(
  token: string
): Promise<{ email: string }> {
  const { email, jti, exp } = AuthService.verifyMagicLinkToken(token);
  if (!jti) throw new Error('Invalid or expired magic link');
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
