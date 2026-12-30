/**
 * When a client last signed in, for the retention rules
 * (shared.account_sign_ins). Never disturbs the sign-in: a problem is
 * logged. Staff and law firm accounts are not recorded.
 */

import { sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { accountSignIns } from '../../drizzle/schema/privacy';
import { logger, toErrorMeta } from '../../utils/logger';

export async function recordSignIn(
  user: { id: string; role?: string | null },
  /** 'session': went on without a new sign-in; saved once a day at most. */
  kind: 'sign_in' | 'session' = 'sign_in'
): Promise<void> {
  if ((user.role ?? 'user') !== 'user') return;
  const now = new Date();
  try {
    if (kind === 'sign_in')
      await db
        .insert(accountSignIns)
        .values({ userId: user.id, lastSignInAt: now })
        .onConflictDoUpdate({
          target: accountSignIns.userId,
          set: { lastSignInAt: now },
        });
    else
      await db
        .insert(accountSignIns)
        .values({ userId: user.id, lastSessionAt: now })
        .onConflictDoUpdate({
          target: accountSignIns.userId,
          set: { lastSessionAt: now },
          where: sql`coalesce(${accountSignIns.lastSessionAt}, '-infinity') < now() - interval '1 day'`,
        });
  } catch (error) {
    logger.error('Sign-in not recorded', toErrorMeta(error));
  }
}
