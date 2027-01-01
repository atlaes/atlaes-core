import { Context, Next } from 'hono';
import { verify } from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { getJwtSecret } from '../utils/env';
import { logger, toErrorMeta } from '../utils/logger';
import { db } from '../utils/db';
import { users } from '../drizzle/schema/shared';
import { isPaymentOperator, operatorMayUse } from './payment-operator';

/**
 * A session issued before the e-mail address was proven (password
 * registration) stays valid only while the account is still unverified.
 * Once the owner proves the address (magic link, Google, verification
 * link) those sessions end: otherwise someone who registered a victim's
 * address first keeps access to the victim's account and claim data.
 */
export async function unverifiedSessionStillValid(
  userId: string
): Promise<boolean> {
  const [row] = await db
    .select({ emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return !!row && !row.emailVerified;
}

export const SESSION_ENDED = 'Your session has ended. Please sign in again.';

/**
 * Staff and law firm sessions are checked against the database on every
 * request (handover v1.2 ch. 11, "including an already open session"): the
 * account is gone, its role is no longer the one in the token (member
 * removed), or the sessions were ended after the token was issued. The same
 * goes for the payment provider's operator. Clients keep the plain token
 * check.
 */
export async function privilegedSessionEnded(token: {
  userId: string;
  role?: string | null;
  iat?: number;
}): Promise<boolean> {
  if (
    token.role !== 'admin' &&
    token.role !== 'law_firm' &&
    !isPaymentOperator(token.role)
  )
    return false;
  const [row] = await db
    .select({
      role: users.role,
      deletedAt: users.deletedAt,
      sessionsRevokedAt: users.sessionsRevokedAt,
    })
    .from(users)
    .where(eq(users.id, token.userId))
    .limit(1);
  return (
    !row ||
    !!row.deletedAt ||
    row.role !== token.role ||
    // iat has whole seconds, as in the refresh (routes/auth.ts).
    (!!row.sessionsRevokedAt &&
      (token.iat ?? 0) <= Math.floor(row.sessionsRevokedAt.getTime() / 1000))
  );
}

/**
 * The session could not be checked (database fault). Access stays closed,
 * but with 503: on 401 the apps would drop the tokens and everybody would
 * have to sign in again.
 */
export const SESSION_CHECK_FAILED =
  'Your sign-in could not be checked right now. Please try again in a moment.';

export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  role: string;
}

export interface AuthContext {
  user: AuthUser;
}

declare module 'hono' {
  interface ContextVariableMap {
    user: AuthUser;
  }
}

export const authMiddleware = async (c: Context, next: Next) => {
  // Staff view of a client account, already checked: middleware/customer-view.
  if (c.get('customerView')) return next();
  let decoded: any;
  try {
    const authHeader = c.req.header('Authorization');

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return c.json({ error: 'Missing or invalid authorization header' }, 401);
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    if (!token) {
      return c.json({ error: 'No token provided' }, 401);
    }

    // Verify JWT token
    decoded = verify(token, getJwtSecret());

    // Session tokens carry no `type`; the 2FA challenge and the e-mail
    // link tokens do and are not sessions.
    if (
      !decoded ||
      !decoded.userId ||
      !decoded.email ||
      decoded.type ||
      isLegacyRefreshToken(decoded)
    ) {
      return c.json({ error: 'Invalid token' }, 401);
    }
  } catch (error: any) {
    logger.error('Auth middleware error:', error);

    if (error instanceof Error) {
      if (error.name === 'TokenExpiredError') {
        return c.json({ error: 'Token expired' }, 401);
      }
      if (error.name === 'JsonWebTokenError') {
        return c.json({ error: 'Invalid token' }, 401);
      }
    }

    return c.json({ error: 'Authentication failed' }, 401);
  }

  try {
    if (
      (decoded.emailVerified !== true &&
        !(await unverifiedSessionStillValid(decoded.userId))) ||
      (await privilegedSessionEnded(decoded))
    )
      return c.json({ error: SESSION_ENDED }, 401);
  } catch (error) {
    logger.error('Session check failed', toErrorMeta(error));
    return c.json({ error: SESSION_CHECK_FAILED }, 503);
  }

  if (!operatorMayUse(decoded.role, c.req.path))
    return c.json({ error: 'Forbidden' }, 403);

  // Set user context
  c.set('user', {
    id: decoded.userId,
    email: decoded.email,
    emailVerified: decoded.emailVerified || false,
    role: decoded.role || 'user',
  });

  await next();
};

/**
 * Refresh tokens from before the access/refresh split carry no `type` but
 * live 7 days; access tokens live 15 minutes. Without this check such a
 * token would pass as a session for up to 7 days after the deploy, beyond
 * the reach of logout. Harmless once those tokens have expired.
 */
function isLegacyRefreshToken(decoded: { iat?: number; exp?: number }) {
  return (
    typeof decoded.iat === 'number' &&
    typeof decoded.exp === 'number' &&
    decoded.exp - decoded.iat > 2 * 60 * 60
  );
}

export const optionalAuthMiddleware = async (c: Context, next: Next) => {
  // Staff view of a client account, already checked: middleware/customer-view.
  if (c.get('customerView')) return next();
  try {
    const authHeader = c.req.header('Authorization');

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);

      if (token) {
        const decoded = verify(token, getJwtSecret()) as any;

        if (
          decoded &&
          decoded.userId &&
          decoded.email &&
          !decoded.type &&
          !isLegacyRefreshToken(decoded) &&
          (decoded.emailVerified === true ||
            (await unverifiedSessionStillValid(decoded.userId))) &&
          !(await privilegedSessionEnded(decoded)) &&
          operatorMayUse(decoded.role, c.req.path)
        ) {
          c.set('user', {
            id: decoded.userId,
            email: decoded.email,
            emailVerified: decoded.emailVerified || false,
            role: decoded.role || 'user',
          });
        }
      }
    }

    await next();
  } catch (error: any) {
    // For optional auth, we don't fail on token errors
    logger.warn('Optional auth middleware error:', error);
    await next();
  }
};
