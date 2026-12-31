import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { OAuth2Client } from 'google-auth-library';
import { logger } from '../utils/logger';
import { env } from '../utils/env';
import {
  AuthService,
  registrationSchema,
  loginSchema,
  passwordChangeSchema,
  magicLinkRequestSchema,
  magicLinkVerifySchema,
  REFRESH_TOKEN_TYPE,
} from '../utils/auth';
import { UserService } from '../services/user';
import {
  authMiddleware,
  optionalAuthMiddleware,
  SESSION_CHECK_FAILED,
} from '../middleware/auth';
import {
  RateLimit,
  rateLimiter,
  rateLimitExceeded,
} from '../middleware/rate-limiter';
import { GPRApplicationService } from '../services/gpr-application';
import {
  createEligibilitySignup,
  eligibilityCheckSchema,
} from '../services/leads/gpr-eligibility';
import {
  friendCodeField,
  introduceByCode,
} from '../services/friend-referrals/introductions';
import { sendGprWelcome } from '../services/leads';
import { inheritPartnerFromLeads } from '../services/partners';
import {
  sendMagicLinkEmail,
  sendPaymentPortalEmail,
  sendPortalSignInEmail,
  sendStaffSignInEmail,
} from '../services/email';
import { isE2eRequest } from '../utils/e2e';
import { originsForStage } from '../utils/allowed-origins';
import { recordSignIn } from '../services/privacy/sign-ins';
import {
  adminRoleUsable,
  isAdminAllowed,
  isNamedAdmin,
} from '../utils/admin-allowlist';
import { ROLE_CAPABILITIES } from '../utils/staff-roles';
import { StaffRolesService } from '../services/staff-roles';
import { db } from '../utils/db';
import { users } from '../drizzle/schema/shared';
import { eq } from 'drizzle-orm';
import { consumeMagicLinkToken, LINK_ALREADY_USED } from '../utils/link-tokens';

/**
 * Who becomes admin at magic-link sign-in: on production only the listed
 * people, elsewhere also the company domains (utils/admin-allowlist).
 */
export function isAutoAdminEmail(
  email: string,
  stage: string | undefined = process.env.APP_STAGE
): boolean {
  return isAdminAllowed(email, stage);
}

/**
 * Whether magic-link sign-in turns this account into an admin. Invited
 * law-firm members on an admin domain stay law_firm (staging firm test
 * accounts would otherwise lose the plain portal sign-in); a named admin
 * (utils/admin-allowlist) is promoted even from law_firm. The firm
 * membership stays, so they keep the portal through the admin's
 * "Partner portal" link.
 */
export function promotesToAdmin(
  email: string,
  role: string | null | undefined,
  stage: string | undefined = process.env.APP_STAGE
): boolean {
  if (role === 'admin' || !isAutoAdminEmail(email, stage)) return false;
  return (
    (role !== 'law_firm' && role !== 'payment_operator') || isNamedAdmin(email)
  );
}

const auth = new Hono();

// Initialize Google OAuth client
const googleClient =
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? new OAuth2Client(
        env.GOOGLE_CLIENT_ID,
        env.GOOGLE_CLIENT_SECRET,
        `${env.FRONTEND_URL}/auth/google/callback`
      )
    : null;

// Register endpoint
auth.post('/register', zValidator('json', registrationSchema), async (c) => {
  try {
    const data = c.req.valid('json');

    // Check if email already exists
    const emailExists = await UserService.emailExists(data.email);
    if (emailExists) {
      return c.json({ error: 'Email already registered' }, 400);
    }

    // Create user
    const user = await UserService.createUser(data);
    await inheritPartnerFromLeads(user.id, user.email);

    // Generate tokens
    const tokens = AuthService.generateTokens({
      userId: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      role: user.role || 'user',
    });
    await recordSignIn(user);

    logger.info(`User registered successfully: ${user.email}`);

    return c.json(
      {
        message: 'User registered successfully',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
          profile: user.profile,
        },
        tokens,
      },
      201
    );
  } catch (error) {
    logger.error('Registration error:', error);
    return c.json({ error: 'Registration failed' }, 500);
  }
});

// Login endpoint
auth.post('/login', zValidator('json', loginSchema), async (c) => {
  try {
    const { email, password } = c.req.valid('json');

    // Verify user credentials
    const user = await UserService.verifyPassword(email, password);

    if (!user) {
      return c.json({ error: 'Invalid email or password' }, 401);
    }

    // Admin and law-firm accounts sign in by e-mail link plus the
    // authenticator code; a password (possibly set by whoever registered
    // the address first) must not open them without the second factor.
    if (
      user.role === 'admin' ||
      user.role === 'law_firm' ||
      user.role === 'payment_operator'
    ) {
      return c.json(
        { error: 'Please sign in with the link sent to your e-mail.' },
        403
      );
    }

    // Generate tokens
    const tokens = AuthService.generateTokens({
      userId: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      role: user.role || 'user',
    });
    await recordSignIn(user);

    logger.info(`User logged in successfully: ${user.email}`);

    return c.json({
      message: 'Login successful',
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        profile: user.profile,
      },
      tokens,
    });
  } catch (error) {
    logger.error('Login error:', error);
    return c.json({ error: 'Login failed' }, 500);
  }
});

// Refresh token endpoint
auth.post(
  '/refresh',
  zValidator('json', z.object({ refreshToken: z.string() })),
  async (c) => {
    const { refreshToken } = c.req.valid('json');
    let payload: ReturnType<typeof AuthService.verifyToken>;
    try {
      payload = AuthService.verifyToken(refreshToken);
    } catch (error) {
      logger.error('Token refresh error:', error);
      return c.json({ error: 'Token refresh failed' }, 401);
    }
    try {
      // Only refresh tokens refresh. Access tokens, 2FA challenges and
      // e-mail link tokens are refused, and so are refresh tokens from
      // before this change (no `type`): those users sign in once more.
      if ((payload as { type?: unknown }).type !== REFRESH_TOKEN_TYPE) {
        return c.json({ error: 'Token refresh failed' }, 401);
      }

      const [stored] = await db
        .select({
          role: users.role,
          emailVerified: users.emailVerified,
          sessionsRevokedAt: users.sessionsRevokedAt,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, payload.userId))
        .limit(1);
      if (!stored || stored.deletedAt) {
        return c.json({ error: 'Token refresh failed' }, 401);
      }
      // Logged out (here or on another device) after this token was issued.
      if (
        stored.sessionsRevokedAt &&
        // iat has whole seconds: a token from the logout second counts as
        // revoked (signing in again takes longer than that).
        (payload.iat ?? 0) <=
          Math.floor(stored.sessionsRevokedAt.getTime() / 1000)
      ) {
        return c.json(
          { error: 'Your session has ended. Please sign in again.' },
          401
        );
      }
      // Sessions from before the address was proven end once it is.
      if (payload.emailVerified !== true && stored.emailVerified === true) {
        return c.json(
          { error: 'Your session has ended. Please sign in again.' },
          401
        );
      }

      // Role and verification come from the database, not the old token.
      const tokens = AuthService.refreshTokens(refreshToken, {
        role: stored.role,
        emailVerified: stored.emailVerified,
      });
      await recordSignIn({ id: payload.userId, role: stored.role }, 'session');

      return c.json({
        message: 'Tokens refreshed successfully',
        tokens,
      });
    } catch (error) {
      // The token is good, the check failed: the app keeps it and retries.
      logger.error('Token refresh error:', error);
      return c.json({ error: SESSION_CHECK_FAILED }, 503);
    }
  }
);

// Logout endpoint. Accepts the access token, or the refresh token in the
// body: after 15 idle minutes the access token has expired, and the logout
// must still end the refresh token.
auth.post('/logout', optionalAuthMiddleware, async (c) => {
  try {
    // Refresh tokens issued until now stop working on every device; the
    // current access token runs out within its 15 minutes.
    let userId: string | undefined = c.get('user')?.id;
    if (!userId) {
      const body = (await c.req.json().catch(() => null)) as {
        refreshToken?: unknown;
      } | null;
      if (typeof body?.refreshToken === 'string') {
        try {
          const payload = AuthService.verifyToken(body.refreshToken);
          if ((payload as { type?: unknown }).type === REFRESH_TOKEN_TYPE) {
            userId = payload.userId;
          }
        } catch {
          // expired or forged: nothing to end
        }
      }
    }
    if (!userId) return c.json({ error: 'Authentication required' }, 401);
    await db
      .update(users)
      .set({ sessionsRevokedAt: new Date() })
      .where(eq(users.id, userId));
    return c.json({ message: 'Logged out successfully' });
  } catch (error) {
    logger.error('Logout error:', error);
    return c.json({ error: 'Logout failed' }, 500);
  }
});

/** Admins only: staff role and what it allows, for the admin app. */
async function staffAccess(user: {
  id: string;
  email: string;
  role?: string | null;
}) {
  if (user.role !== 'admin' || !adminRoleUsable(user.email)) return {};
  const staffRole = await StaffRolesService.roleOf(user);
  return { staffRole, capabilities: ROLE_CAPABILITIES[staffRole] };
}

// Get current user endpoint: the token's claims plus the stored profile, in
// the shape of the sign-in responses, so a reloaded app can show the name.
auth.get('/me', authMiddleware, async (c) => {
  try {
    const user = c.get('user');
    const stored = await UserService.findById(user.id);
    if (!stored) {
      return c.json({ error: 'User not found' }, 404);
    }
    return c.json({
      user: {
        id: stored.id,
        email: stored.email,
        emailVerified: stored.emailVerified,
        role: stored.role || user.role || 'user',
        profile: stored.profile,
        ...(await staffAccess(stored)),
      },
    });
  } catch (error) {
    logger.error('Get user error:', error);
    return c.json({ error: 'Failed to get user' }, 500);
  }
});

// Update profile endpoint
auth.put(
  '/profile',
  authMiddleware,
  zValidator(
    'json',
    z.object({
      firstName: z.string().min(1).optional(),
      lastName: z.string().min(1).optional(),
      phone: z.string().optional(),
      dateOfBirth: z.string().optional(),
      nationality: z.string().length(2).optional(),
    })
  ),
  async (c) => {
    try {
      const user = c.get('user');
      const data = c.req.valid('json');

      const updatedUser = await UserService.updateProfile(user.id, data);

      return c.json({
        message: 'Profile updated successfully',
        user: updatedUser,
      });
    } catch (error) {
      logger.error('Profile update error:', error);
      return c.json({ error: 'Profile update failed' }, 500);
    }
  }
);

// Change password endpoint
auth.put(
  '/change-password',
  authMiddleware,
  zValidator('json', passwordChangeSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const { currentPassword, newPassword } = c.req.valid('json');

      // Verify current password
      const isValid = await UserService.verifyPassword(
        (user as any).email,
        currentPassword
      );
      if (!isValid) {
        return c.json({ error: 'Current password is incorrect' }, 400);
      }

      // Update password
      await UserService.changePassword(user.id, newPassword);

      return c.json({ message: 'Password changed successfully' });
    } catch (error) {
      logger.error('Password change error:', error);
      return c.json({ error: 'Password change failed' }, 500);
    }
  }
);

// Verify email endpoint
auth.post(
  '/verify-email',
  zValidator('json', z.object({ token: z.string() })),
  async (c) => {
    try {
      const { token } = c.req.valid('json');

      // A signed e-mail link token, never a bare user id: the endpoint is
      // unauthenticated, and taking an id let anyone verify any account.
      let email: string;
      try {
        ({ email } = await consumeMagicLinkToken(token));
      } catch (e) {
        if (e instanceof Error && e.message === LINK_ALREADY_USED)
          return c.json({ error: LINK_ALREADY_USED }, 400);
        return c.json({ error: 'Invalid or expired verification link' }, 400);
      }
      const user = await UserService.findByEmail(email);
      if (!user) {
        return c.json({ error: 'Invalid or expired verification link' }, 400);
      }
      await UserService.markEmailOwnerVerified(user.id);

      return c.json({
        message: 'Email verified successfully',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: true,
        },
      });
    } catch (error) {
      logger.error('Email verification error:', error);
      return c.json({ error: 'Email verification failed' }, 400);
    }
  }
);

// Origins a magic link may send the user back to (callbackUrl); the link
// returns to the site it was requested from. Keep in step with the CORS
// allowlist in middleware/cors.ts. Production accepts only the origins in
// APP_ORIGINS instead (utils/allowed-origins.ts).
const ALLOWED_ORIGINS = [
  'https://vbl.atlaes.de',
  'https://staging.vbl.atlaes.de',
  'https://companypension.de',
  'https://www.companypension.de',
  'https://admin.atlaes.de',
  'https://staging.admin.atlaes.de',
  'https://gpr.atlaes.de',
  'https://staging.gpr.atlaes.de',
  'https://www.germanypensionrefund.com',
  'https://germanypensionrefund.com',
  'https://de.germanypensionrefund.com',
  'http://localhost:3000',
  'http://localhost:3002',
  'http://localhost:3003',
];

/** Origins of the GPR app (apps/gpr); their sign-in mail is GPR-branded. */
const GPR_ORIGINS = [
  'https://gpr.atlaes.de',
  'https://staging.gpr.atlaes.de',
  'https://www.germanypensionrefund.com',
  'https://germanypensionrefund.com',
  'https://de.germanypensionrefund.com',
  'http://localhost:3002',
];

/** The request comes from this stage's GPR app (GPR_FRONTEND_URL). */
function isFromGprApp(origin: string | undefined): boolean {
  if (!origin) return false;
  const configured = process.env.GPR_FRONTEND_URL?.replace(/\/$/, '');
  return origin === configured || GPR_ORIGINS.includes(origin);
}

/**
 * Where to send the user after sign-in: a path on the app's own origin.
 * One leading slash, not two (`//evil.com` is protocol-relative) and no
 * backslashes (browsers read `/\evil.com` the same way). The apps apply
 * the same rule to every `?redirect=` they follow.
 */
export const SAFE_REDIRECT_PATH = /^\/(?!\/)[^\\]*$/;

// Magic-link requests send mail: capped per client address here and per
// e-mail address inside the handler, so one inbox cannot be flooded from
// many addresses either.
const magicLinkIpLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many sign-in link requests. Please try again in a few minutes.',
});
const magicLinkEmailLimit = new RateLimit({ windowMs: 60 * 60 * 1000, max: 5 });

// Extended magic link request schema with optional GPR session data
const extendedMagicLinkRequestSchema = z.object({
  email: z.string().email(),
  callbackUrl: z.string().url().optional(),
  redirectUrl: z
    .string()
    .max(200)
    .regex(SAFE_REDIRECT_PATH, 'redirectUrl must be a relative path')
    .optional(),
  gprSessionData: z
    .object({
      calculatorData: z.object({
        numberOfJobs: z.number().min(1),
        jobs: z.array(
          z.object({
            startMonth: z.string(),
            startYear: z.string(),
            endMonth: z.string(),
            endYear: z.string(),
            monthlySalary: z.number(),
            sector: z.string(),
            state: z.string().optional(),
            supplementaryPension: z.string().optional(),
          })
        ),
        calculationResult: z.object({
          statePensionRefund: z.number(),
          supplementaryRefund: z.number(),
          totalRefund: z.number(),
          totalMonthsContributed: z.number(),
          details: z.object({
            drvEligible: z.boolean(),
            drvReason: z.string(),
            supplementaryEligible: z.boolean(),
            supplementaryReason: z.string(),
          }),
        }),
      }),
      eligibilityData: z
        .object({
          citizenship: z.string().optional(),
          residence: z.string().optional(),
          lastEmploymentMonth: z.string().optional(),
          lastEmploymentYear: z.string().optional(),
          contributionDuration: z.string().optional(),
          dateOfBirth: z.string().optional(),
          // GPR-ELIG-2026-11-10 check (/check/3-step); accepted, not stored
          // on the pending session (the answers go to eligibilityCheck).
          secondCitizenship: z.string().optional().nullable(),
          ruleSet: z.string().optional(),
          result: z.string().optional(),
          blockReason: z.string().optional().nullable(),
          eligibilityResult: z
            .object({
              isEligible: z.boolean(),
              reasons: z.array(z.string()),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
  // GPR eligibility check the visitor attested to before creating the
  // account (stored as a gpr-elig-signup lead). A malformed record is
  // logged and dropped: it must never block the sign-in link.
  eligibilityCheck: eligibilityCheckSchema.optional().catch((ctx) => {
    logger.warn('Ignoring invalid eligibilityCheck on magic-link request', {
      issues: ctx.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
    return undefined;
  }),
  /** A friend's referral code; anything else is left out. */
  friendCode: friendCodeField,
});

// Request magic link endpoint (with optional GPR session data)
auth.post(
  '/magic-link/request',
  magicLinkIpLimiter,
  zValidator('json', extendedMagicLinkRequestSchema),
  async (c) => {
    try {
      const {
        email,
        callbackUrl,
        redirectUrl,
        gprSessionData,
        eligibilityCheck,
        friendCode,
      } = c.req.valid('json');

      // Staging e2e login (utils/e2e.ts): a secret-bearing request for an
      // @e2e.test address gets the link in the response instead of by mail
      // and is exempt from the per-address cap.
      const isE2e = isE2eRequest(c, email);

      if (!isE2e) {
        const perEmail = magicLinkEmailLimit.hit(email.trim().toLowerCase());
        if (!perEmail.allowed) {
          return rateLimitExceeded(
            c,
            perEmail,
            'Too many sign-in links were requested for this e-mail address. Please try again later.'
          );
        }
      }

      // If GPR session data is provided, save it to pending sessions
      if (gprSessionData) {
        const ipAddress =
          c.req.header('x-forwarded-for') ||
          c.req.header('x-real-ip') ||
          'unknown';
        const userAgent = c.req.header('user-agent') || 'unknown';

        try {
          await GPRApplicationService.savePendingSession({
            email,
            calculatorData: gprSessionData.calculatorData,
            eligibilityData: gprSessionData.eligibilityData,
            ipAddress,
            userAgent,
          });
          logger.info(`GPR session data saved for: ${email}`);
        } catch (sessionError) {
          logger.error('Failed to save GPR session data:', sessionError);
          // Don't fail the magic link request if session save fails
        }
      }

      // Eligibility check from the GPR funnel: keep what was attested.
      if (eligibilityCheck) {
        try {
          await createEligibilitySignup(email, eligibilityCheck, {
            ipAddress:
              c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
              c.req.header('x-real-ip') ??
              null,
            userAgent: c.req.header('user-agent') ?? null,
          });
        } catch (signupError) {
          logger.error('Failed to store eligibility sign-up record:', {
            message:
              signupError instanceof Error
                ? signupError.message
                : String(signupError),
          });
          // Don't fail the magic link request if this save fails
        }
      }

      await introduceByCode({ code: friendCode, email, entry: 'signup' });

      // Generate magic link token (works for both existing and new users)
      const token = AuthService.generateMagicLinkToken(email);
      const baseUrl =
        callbackUrl && originsForStage(ALLOWED_ORIGINS).includes(callbackUrl)
          ? callbackUrl
          : env.FRONTEND_URL;
      const baseMagicLinkUrl = AuthService.generateMagicLinkUrl(token, baseUrl);
      // On the admin site a law-firm member always lands on the (German)
      // portal pages, also from the staff login. The client sites have no
      // /portal: their links stay as asked for.
      const onAdminSite = baseUrl === env.ADMIN_URL.replace(/\/$/, '');
      const accountRole = (await UserService.findByEmail(email))?.role;
      const firmMember = accountRole === 'law_firm';
      // The payment provider's operator lands on the payment portal.
      const operator = accountRole === 'payment_operator';
      const redirect =
        operator && onAdminSite
          ? '/summitfx'
          : firmMember && onAdminSite && !redirectUrl?.startsWith('/portal')
            ? '/portal'
            : redirectUrl;
      const magicLinkUrl = redirect
        ? `${baseMagicLinkUrl}&redirect=${encodeURIComponent(redirect)}`
        : baseMagicLinkUrl;

      // Send magic link email (skips in local dev, sends via SES in prod).
      // A link for the GPR app gets the GPR-branded mail; production (GPR
      // only) sets MAIL_BRAND so admin and law-firm links are GPR too.
      // Partner portal sign-ins (asked for on the portal login page, or by
      // a law-firm member anywhere) get the portal mail, not the client
      // "continue your claim" one. The staff login has its own wording too.
      if (!isE2e) {
        if (operator) {
          await sendPaymentPortalEmail(email, { magicLinkUrl });
        } else if (firmMember || redirect?.startsWith('/portal')) {
          await sendPortalSignInEmail(email, { magicLinkUrl });
        } else if (onAdminSite) {
          await sendStaffSignInEmail(email, { magicLinkUrl });
        } else {
          await sendMagicLinkEmail(
            email,
            magicLinkUrl,
            env.MAIL_BRAND ??
              (GPR_ORIGINS.includes(baseUrl) ? 'gpr' : 'companypension')
          );
        }
      }
      // The URL is a live sign-in token: never write it to production logs.
      if (env.NODE_ENV === 'development') {
        logger.info(`Magic link for ${email}: ${magicLinkUrl}`);
      } else {
        logger.info(`Magic link sent to ${email}`);
      }

      // Only include the magic link in the response outside production:
      // local dev auto-verifies with it and the test suite extracts the token.
      const response: Record<string, string> = {
        message: 'Magic link sent to your email address.',
      };
      if (env.NODE_ENV === 'development' || env.NODE_ENV === 'test' || isE2e) {
        response.magicLink = magicLinkUrl;
      }

      return c.json(response);
    } catch (error) {
      logger.error('Magic link request error:', error);
      logger.error('Error details:', {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        error: error,
      });
      return c.json({ error: 'Failed to send magic link' }, 500);
    }
  }
);

// Verify magic link endpoint
auth.post(
  '/magic-link/verify',
  zValidator('json', magicLinkVerifySchema),
  async (c) => {
    try {
      const { token } = c.req.valid('json');

      // Verify magic link token
      // Uses the link up: a second use is refused.
      const { email } = await consumeMagicLinkToken(token);

      // Find user by email
      let user = await UserService.findByEmail(email);
      const isNewUser = !user;

      // If user doesn't exist, create a new account
      if (!user) {
        logger.info(`Creating new user account via magic link: ${email}`);

        // Create user with minimal data (no password required)
        user = await UserService.createUser({
          email,
          password: '', // Empty password for magic link users
          firstName: '', // Will be filled later in profile
          lastName: '', // Will be filled later in profile
          skipPasswordHash: true, // Skip password hashing for magic link users
        });

        logger.info(`New user created via magic link: ${user.email}`);
      }

      // Referral partner (services/partners.ts): an account without one
      // takes the credit of its first partner-credited eligibility lead.
      await inheritPartnerFromLeads(user.id, user.email);

      // The link proves the address: verify the account, and if it was
      // registered with a password before (possibly by someone else),
      // clear that password and end the earlier sessions.
      if (!user.emailVerified) {
        await UserService.markEmailOwnerVerified(user.id);
        user = { ...user, emailVerified: true };
      }

      // Auto-assign the admin role to the allowed addresses
      // (utils/admin-allowlist: on production the named list only). Invited
      // law-firm members keep their role unless they are a named admin
      // (see promotesToAdmin).
      if (promotesToAdmin(email, user.role)) {
        await db
          .update(users)
          .set({ role: 'admin' })
          .where(eq(users.id, user.id));
        user = { ...user, role: 'admin' };
        logger.info(`Auto-assigned admin role to ${email}`);
      }

      // Law-firm members: record the first portal sign-in so ops can tell
      // an invited member from one who is in.
      if (user.role === 'law_firm' || user.role === 'admin') {
        try {
          const { LawFirmService } = await import('../services/law-firm');
          await LawFirmService.markSignedIn(user.id);
        } catch (signInError) {
          logger.warn('Could not stamp law-firm first sign-in', {
            error:
              signInError instanceof Error
                ? signInError.message
                : String(signInError),
          });
        }
      }

      // Law-firm members get no session from the link alone: they finish
      // with a TOTP code at /api/auth/2fa (portal brief: 2FA required).
      if (user.role === 'law_firm' || user.role === 'payment_operator') {
        const { createChallengeToken, TotpService } =
          await import('../services/totp/service');
        return c.json({
          message: 'Two-factor sign-in required',
          twoFactorRequired: true,
          enrolmentRequired: !(await TotpService.isEnrolled(user.id)),
          user: { id: user.id, email: user.email },
          ...createChallengeToken({
            userId: user.id,
            email: user.email,
            emailVerified: !!user.emailVerified,
            role: user.role,
          }),
        });
      }

      // Generate authentication tokens
      const authTokens = AuthService.generateTokens({
        userId: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role || 'user',
      });
      await recordSignIn(user);

      // Migrate any pending GPR session to application
      let gprApplication = null;
      try {
        gprApplication = await GPRApplicationService.migrateToApplication(
          email,
          user.id
        );
        if (gprApplication) {
          logger.info(
            `GPR session migrated to application ${gprApplication.id} for user ${user.id}`
          );
        }
      } catch (migrationError) {
        logger.error('Failed to migrate GPR session:', migrationError);
        // Don't fail the login if migration fails
      }

      logger.info(`User logged in via magic link: ${user.email}`);

      // The founder's welcome letter, once: when this sign-in created a
      // client account from the GPR app. Never fails the sign-in.
      if (
        isNewUser &&
        user.role !== 'admin' &&
        isFromGprApp(c.req.header('origin'))
      ) {
        try {
          await sendGprWelcome({
            email: user.email,
            firstName: user.profile?.firstName,
          });
        } catch (welcomeError) {
          logger.error('Failed to send the GPR welcome e-mail:', {
            message:
              welcomeError instanceof Error
                ? welcomeError.message
                : String(welcomeError),
          });
        }
      }

      return c.json({
        message: 'Login successful',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
          profile: user.profile,
        },
        tokens: authTokens,
        isNewUser: isNewUser || !user.profile?.firstName,
        gprApplication, // Include the migrated application if available
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Invalid or expired magic link'
      ) {
        return c.json({ error: 'Invalid or expired magic link' }, 400);
      }
      if (error instanceof Error && error.message === LINK_ALREADY_USED) {
        return c.json({ error: LINK_ALREADY_USED }, 400);
      }
      logger.error('Magic link verification error:', error);
      return c.json(
        { error: 'Account creation failed. Please try again.' },
        500
      );
    }
  }
);

// Google OAuth: lets the sign-up screens hide the button when the client
// credentials are not set (staging returned 500 from /google/authorize).
auth.get('/google/config', (c) => c.json({ configured: !!googleClient }));

// Google OAuth: Get authorization URL
auth.get('/google/authorize', async (c) => {
  try {
    if (!googleClient) {
      return c.json({ error: 'Google OAuth not configured' }, 500);
    }

    const authUrl = googleClient.generateAuthUrl({
      access_type: 'offline',
      scope: [
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
      ],
      prompt: 'consent',
    });

    return c.json({ authUrl });
  } catch (error) {
    logger.error('Google OAuth authorization error:', error);
    return c.json({ error: 'Failed to generate authorization URL' }, 500);
  }
});

// Google OAuth: Verify token and create/login user
auth.post(
  '/google/verify',
  zValidator('json', z.object({ code: z.string() })),
  async (c) => {
    try {
      if (!googleClient) {
        return c.json({ error: 'Google OAuth not configured' }, 500);
      }

      const { code } = c.req.valid('json');

      // Exchange code for tokens
      const { tokens } = await googleClient.getToken(code);
      googleClient.setCredentials(tokens);

      // Get user info from Google
      const ticket = await googleClient.verifyIdToken({
        idToken: tokens.id_token!,
        audience: env.GOOGLE_CLIENT_ID!,
      });

      const payload = ticket.getPayload();
      if (!payload) {
        return c.json({ error: 'Invalid token payload' }, 400);
      }

      const email = payload.email;
      const googleId = payload.sub;
      const firstName = payload.given_name || '';
      const lastName = payload.family_name || '';
      const emailVerified = payload.email_verified || false;

      if (!email) {
        return c.json({ error: 'Email not provided by Google' }, 400);
      }
      // Sign-in links to the account with this address, so Google must
      // vouch for it: an unverified Google address could take over (or
      // pre-register) someone else's account.
      if (!emailVerified) {
        return c.json(
          {
            error:
              'Google has not verified this e-mail address. Please verify it with Google, or sign in with an e-mail link.',
          },
          400
        );
      }

      // Find or create user
      const user = await UserService.findOrCreateOAuthUser({
        email,
        authProvider: 'google',
        authProviderId: googleId,
        firstName,
        lastName,
        emailVerified,
      });
      await inheritPartnerFromLeads(user.id, user.email);

      // Generate authentication tokens
      const authTokens = AuthService.generateTokens({
        userId: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role || 'user',
      });
      await recordSignIn(user);

      logger.info(`User logged in via Google OAuth: ${user.email}`);

      return c.json({
        message: 'Login successful',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
          profile: user.profile,
        },
        tokens: authTokens,
        isNewUser: !user.profile?.firstName, // Indicate if this is a new user
      });
    } catch (error) {
      logger.error('Google OAuth verification error:', error);
      return c.json({ error: 'Google authentication failed' }, 400);
    }
  }
);

// Google OAuth: Verify ID token directly (for client-side flow)
auth.post(
  '/google/verify-id-token',
  zValidator('json', z.object({ idToken: z.string() })),
  async (c) => {
    try {
      if (!googleClient) {
        return c.json({ error: 'Google OAuth not configured' }, 500);
      }

      const { idToken } = c.req.valid('json');

      // Verify the ID token
      const ticket = await googleClient.verifyIdToken({
        idToken,
        audience: env.GOOGLE_CLIENT_ID!,
      });

      const payload = ticket.getPayload();
      if (!payload) {
        return c.json({ error: 'Invalid token payload' }, 400);
      }

      const email = payload.email;
      const googleId = payload.sub;
      const firstName = payload.given_name || '';
      const lastName = payload.family_name || '';
      const emailVerified = payload.email_verified || false;

      if (!email) {
        return c.json({ error: 'Email not provided by Google' }, 400);
      }
      // Sign-in links to the account with this address, so Google must
      // vouch for it: an unverified Google address could take over (or
      // pre-register) someone else's account.
      if (!emailVerified) {
        return c.json(
          {
            error:
              'Google has not verified this e-mail address. Please verify it with Google, or sign in with an e-mail link.',
          },
          400
        );
      }

      // Find or create user
      const user = await UserService.findOrCreateOAuthUser({
        email,
        authProvider: 'google',
        authProviderId: googleId,
        firstName,
        lastName,
        emailVerified,
      });
      await inheritPartnerFromLeads(user.id, user.email);

      // Generate authentication tokens
      const authTokens = AuthService.generateTokens({
        userId: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role || 'user',
      });
      await recordSignIn(user);

      logger.info(`User logged in via Google OAuth: ${user.email}`);

      return c.json({
        message: 'Login successful',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
          profile: user.profile,
        },
        tokens: authTokens,
        isNewUser: !user.profile?.firstName, // Indicate if this is a new user
      });
    } catch (error) {
      logger.error('Google OAuth ID token verification error:', error);
      return c.json({ error: 'Google authentication failed' }, 400);
    }
  }
);

// ============================================
// Apple Sign-In Routes
// ============================================

// Apple Sign-In configuration check
const isAppleConfigured = !!(
  env.APPLE_CLIENT_ID &&
  env.APPLE_TEAM_ID &&
  env.APPLE_KEY_ID &&
  env.APPLE_PRIVATE_KEY
);

// Apple Sign-In: Verify ID token
auth.post(
  '/apple/verify',
  zValidator(
    'json',
    z.object({
      idToken: z.string(),
      user: z
        .object({
          email: z.string().email().optional(),
          name: z
            .object({
              firstName: z.string().optional(),
              lastName: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    })
  ),
  async (c) => {
    try {
      if (!isAppleConfigured) {
        return c.json(
          {
            error: 'Apple Sign-In not configured',
            hint: 'Set APPLE_CLIENT_ID, APPLE_TEAM_ID, APPLE_KEY_ID, and APPLE_PRIVATE_KEY',
          },
          500
        );
      }

      const { idToken, user: appleUserData } = c.req.valid('json');

      // Decode the JWT to extract claims (Apple ID tokens are JWTs)
      // In production, you should verify the token with Apple's public keys
      const tokenParts = idToken.split('.');
      if (tokenParts.length !== 3) {
        return c.json({ error: 'Invalid token format' }, 400);
      }

      // Decode payload (base64url)
      const payload = JSON.parse(
        Buffer.from(tokenParts[1], 'base64url').toString('utf8')
      );

      // Verify issuer and audience
      if (payload.iss !== 'https://appleid.apple.com') {
        return c.json({ error: 'Invalid token issuer' }, 400);
      }

      if (payload.aud !== env.APPLE_CLIENT_ID) {
        return c.json({ error: 'Invalid token audience' }, 400);
      }

      // Check expiration
      if (payload.exp && payload.exp < Date.now() / 1000) {
        return c.json({ error: 'Token expired' }, 400);
      }

      const email = payload.email || appleUserData?.email;
      const appleId = payload.sub;

      if (!email) {
        return c.json({ error: 'Email not provided by Apple' }, 400);
      }

      // Apple only sends user info on first sign-in, so we use it if available
      const firstName = appleUserData?.name?.firstName || '';
      const lastName = appleUserData?.name?.lastName || '';

      // Find or create user
      const user = await UserService.findOrCreateOAuthUser({
        email,
        authProvider: 'apple',
        authProviderId: appleId,
        firstName,
        lastName,
        emailVerified: true, // Apple verifies email
      });
      await inheritPartnerFromLeads(user.id, user.email);

      // Generate authentication tokens
      const authTokens = AuthService.generateTokens({
        userId: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role || 'user',
      });
      await recordSignIn(user);

      logger.info(`User logged in via Apple Sign-In: ${user.email}`);

      return c.json({
        message: 'Login successful',
        user: {
          id: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
          profile: user.profile,
        },
        tokens: authTokens,
        isNewUser: !user.profile?.firstName,
      });
    } catch (error) {
      logger.error('Apple Sign-In verification error:', error);
      return c.json({ error: 'Apple authentication failed' }, 400);
    }
  }
);

// Apple Sign-In: Check if configured
auth.get('/apple/config', async (c) => {
  return c.json({
    configured: isAppleConfigured,
    clientId: isAppleConfigured ? env.APPLE_CLIENT_ID : undefined,
  });
});

export default auth;
