import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getJwtSecret } from '../utils/env';
import { logger } from '../utils/logger';

// Password validation schema
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be less than 128 characters')
  .regex(
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/,
    'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
  );

// Email validation schema
export const emailSchema = z
  .string()
  .email('Invalid email format')
  .max(255, 'Email must be less than 255 characters');

// Registration schema
export const registrationSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  firstName: z.string().min(1, 'First name is required').max(100),
  lastName: z.string().min(1, 'Last name is required').max(100),
  dateOfBirth: z.string().optional(),
  nationality: z.string().length(2).optional(),
  phone: z.string().max(20).optional(),
});

// Login schema
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required'),
});

// Password change schema
export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: passwordSchema,
});

// Magic link request schema
export const magicLinkRequestSchema = z.object({
  email: emailSchema,
});

// Magic link verification schema
export const magicLinkVerifySchema = z.object({
  token: z.string().min(1, 'Token is required'),
});

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface TokenPayload {
  userId: string;
  email: string;
  emailVerified: boolean;
  role: string;
  // Unix seconds the second factor was completed (law-firm portal 2FA).
  // Kept across refreshes; the portal guard checks its age.
  mfa?: number;
  iat?: number;
  exp?: number;
}

export const REFRESH_TOKEN_TYPE = 'refresh';

export class AuthService {
  private static readonly SALT_ROUNDS = 12;
  private static readonly ACCESS_TOKEN_EXPIRY = '15m';
  private static readonly REFRESH_TOKEN_EXPIRY = '7d';

  /**
   * Hash a password using bcrypt
   */
  static async hashPassword(password: string): Promise<string> {
    try {
      return await bcrypt.hash(password, this.SALT_ROUNDS);
    } catch (error) {
      logger.error(
        'Password hashing error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Failed to hash password');
    }
  }

  /**
   * Verify a password against its hash
   */
  static async verifyPassword(
    password: string,
    hash: string
  ): Promise<boolean> {
    try {
      return await bcrypt.compare(password, hash);
    } catch (error) {
      logger.error(
        'Password verification error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Failed to verify password');
    }
  }

  /**
   * Generate JWT tokens for a user
   */
  static generateTokens(
    payload: Omit<TokenPayload, 'iat' | 'exp'>
  ): AuthTokens {
    try {
      const accessTokenPayload = {
        ...payload,
      };

      // `type: 'refresh'` keeps the two apart: the auth middleware refuses
      // any typed token as a session, and /auth/refresh accepts only this
      // type, so neither token can stand in for the other.
      const refreshTokenPayload = {
        ...payload,
        type: REFRESH_TOKEN_TYPE,
      };

      const accessToken = jwt.sign(
        accessTokenPayload,
        getJwtSecret(),
        {
          expiresIn: this.ACCESS_TOKEN_EXPIRY,
        }
      );

      const refreshToken = jwt.sign(
        refreshTokenPayload,
        getJwtSecret(),
        {
          expiresIn: this.REFRESH_TOKEN_EXPIRY,
        }
      );

      return { accessToken, refreshToken };
    } catch (error) {
      logger.error(
        'Token generation error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Failed to generate tokens');
    }
  }

  /**
   * Verify and decode a JWT token
   */
  static verifyToken(token: string): TokenPayload {
    try {
      return jwt.verify(token, getJwtSecret()) as TokenPayload;
    } catch (error) {
      logger.error(
        'Token verification error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Invalid token');
    }
  }

  /**
   * Generate a new access token from a refresh token
   */
  static refreshAccessToken(refreshToken: string): string {
    try {
      const payload = this.verifyToken(refreshToken);
      if ((payload as { type?: unknown }).type !== REFRESH_TOKEN_TYPE) {
        throw new Error('Not a refresh token');
      }

      // Create payload without exp - let jwt.sign handle expiry via expiresIn option
      const newAccessTokenPayload = {
        userId: payload.userId,
        email: payload.email,
        emailVerified: payload.emailVerified,
        role: payload.role || 'user',
        ...(typeof payload.mfa === 'number' ? { mfa: payload.mfa } : {}),
      };

      return jwt.sign(newAccessTokenPayload, getJwtSecret(), {
        expiresIn: this.ACCESS_TOKEN_EXPIRY,
      });
    } catch (error) {
      logger.error(
        'Token refresh error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Failed to refresh token');
    }
  }

  /**
   * Generate new tokens from a refresh token. `current` carries the stored
   * role and verification state, which win over what the old token says.
   */
  static refreshTokens(
    refreshToken: string,
    current?: { role?: string | null; emailVerified?: boolean | null }
  ): AuthTokens {
    try {
      const payload = this.verifyToken(refreshToken);
      if ((payload as { type?: unknown }).type !== REFRESH_TOKEN_TYPE) {
        throw new Error('Not a refresh token');
      }
      const role = current?.role || payload.role || 'user';
      const emailVerified =
        typeof current?.emailVerified === 'boolean'
          ? current.emailVerified
          : payload.emailVerified;

      // Create payloads without exp - let jwt.sign handle expiry via expiresIn option
      const newAccessTokenPayload = {
        userId: payload.userId,
        email: payload.email,
        emailVerified,
        role,
        ...(typeof payload.mfa === 'number' ? { mfa: payload.mfa } : {}),
      };

      const accessToken = jwt.sign(newAccessTokenPayload, getJwtSecret(), {
        expiresIn: this.ACCESS_TOKEN_EXPIRY,
      });

      const refreshTokenPayload = {
        ...newAccessTokenPayload,
        type: REFRESH_TOKEN_TYPE,
      };

      const newRefreshToken = jwt.sign(refreshTokenPayload, getJwtSecret(), {
        expiresIn: this.REFRESH_TOKEN_EXPIRY,
      });

      return { accessToken, refreshToken: newRefreshToken };
    } catch (error) {
      logger.error(
        'Token refresh error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Failed to refresh token');
    }
  }

  /**
   * Validate password strength
   */
  static validatePassword(password: string): {
    isValid: boolean;
    errors: string[];
  } {
    try {
      passwordSchema.parse(password);
      return { isValid: true, errors: [] };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return { isValid: false, errors: error.errors.map((e) => e.message) };
      }
      return { isValid: false, errors: ['Invalid password'] };
    }
  }

  /**
   * Validate email format
   */
  static validateEmail(email: string): { isValid: boolean; errors: string[] } {
    try {
      emailSchema.parse(email);
      return { isValid: true, errors: [] };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return { isValid: false, errors: error.errors.map((e) => e.message) };
      }
      return { isValid: false, errors: ['Invalid email'] };
    }
  }

  /**
   * Generate a secure random string for MFA secrets
   */
  static generateMFASecret(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let result = '';
    for (let i = 0; i < 32; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  /**
   * Generate a magic link token
   */
  static generateMagicLinkToken(email: string): string {
    const payload = {
      email,
      type: 'magic_link',
      // The link's id: utils/link-tokens.ts accepts each id once.
      jti: randomUUID(),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 15 * 60, // 15 minutes expiry
    };

    return jwt.sign(payload, getJwtSecret());
  }

  /**
   * Verify a magic link token
   */
  static verifyMagicLinkToken(token: string): {
    email: string;
    type: string;
    jti: string | null;
    iat: number;
    exp: number;
  } {
    try {
      const payload = jwt.verify(token, getJwtSecret()) as any;

      if (payload.type !== 'magic_link') {
        throw new Error('Invalid token type');
      }

      return {
        email: payload.email,
        type: payload.type,
        jti: typeof payload.jti === 'string' ? payload.jti : null,
        iat: payload.iat,
        exp: payload.exp,
      };
    } catch (error) {
      logger.error(
        'Magic link token verification error:',
        error as unknown as Record<string, unknown>
      );
      throw new Error('Invalid or expired magic link');
    }
  }

  /**
   * Generate a magic link URL
   */
  static generateMagicLinkUrl(
    token: string,
    baseUrl: string = 'http://localhost:3000'
  ): string {
    return `${baseUrl}/auth/magic-link?token=${token}`;
  }
}
