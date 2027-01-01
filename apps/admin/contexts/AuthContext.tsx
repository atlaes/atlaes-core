'use client';

import type { AxiosRequestConfig } from 'axios';

import React, { createContext, useContext, useEffect, useState } from 'react';
import apiClient from '../lib/api';
import { sessionIsOver } from '../lib/session';
import { saveChallenge } from '../lib/two-factor-api';
import type { StaffRole } from '../lib/staff-api';

// Roles this app serves. Admins land on /claims, law-firm users on /portal.
export type AppRole = 'admin' | 'law_firm' | 'payment_operator';
const APP_ROLES: AppRole[] = ['admin', 'law_firm', 'payment_operator'];

export function isAppRole(role: unknown): role is AppRole {
  return typeof role === 'string' && APP_ROLES.includes(role as AppRole);
}

export function homeForRole(role: AppRole | null | undefined): string {
  if (role === 'payment_operator') return '/summitfx';
  return role === 'law_firm' ? '/portal' : '/home';
}

export interface AdminUser {
  id: string;
  email: string;
  emailVerified: boolean;
  role: AppRole;
  /** Admins only; the server enforces them (backend utils/staff-roles.ts). */
  staffRole?: StaffRole;
  capabilities?: string[];
  profile?: {
    id: string;
    firstName: string;
    lastName: string;
  };
}

interface AuthContextType {
  user: AdminUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  error: string | null;
  // redirectUrl: where the link returns to after sign-in (the portal
  // login asks for '/portal…' so the mail and the landing are the portal's).
  requestMagicLink: (
    email: string,
    redirectUrl?: string
  ) => Promise<{ magicLink?: string }>;
  // twoFactorRequired: law-firm sign-in continues at /auth/portal-sign-in.
  verifyMagicLink: (token: string) => Promise<{ twoFactorRequired?: boolean }>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    return {
      user: null,
      isLoading: true,
      isAuthenticated: false,
      error: null,
      requestMagicLink: async () => ({ magicLink: undefined }),
      verifyMagicLink: async () => ({}),
      logout: () => {},
    } as AuthContextType;
  }
  return context;
};

/**
 * What the signed-in staff member may do (backend utils/staff-roles.ts).
 * Unknown counts as allowed: the server decides, this only hides forms.
 */
export function useCan(): (capability: string) => boolean {
  const { user } = useAuth();
  return (capability) => user?.capabilities?.includes(capability) !== false;
}

/**
 * Redirect guard for role-gated pages. Sends anonymous users to the login
 * page and signed-in users of the wrong role to their own home.
 */
export function useRequireRole(role: AppRole) {
  const auth = useAuth();
  const allowed = auth.user?.role === role;
  return { ...auth, allowed };
}

function decodeJwtPayload(token: string): Record<string, any> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    // JWT segments are base64url (- and _, no padding), which atob rejects.
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

const ACCESS_DENIED =
  'Access denied — this sign-in is for ops and partner law firm accounts';

const CHECK_FAILED =
  'Your sign-in could not be checked right now. Please reload the page in a moment.';

/** /auth/me; a short fault of the server is waited out. */
async function getMe(tries = 4): Promise<{ data: { user: AdminUser } }> {
  try {
    return await apiClient.get('/auth/me');
  } catch (error) {
    if (tries <= 1 || sessionIsOver(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return getMe(tries - 1);
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isAuthenticated = !!user;

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const token = localStorage.getItem('accessToken');
        if (!token) {
          setIsLoading(false);
          return;
        }

        const payload = decodeJwtPayload(token);
        if (!payload || !isAppRole(payload.role)) {
          localStorage.removeItem('accessToken');
          localStorage.removeItem('refreshToken');
          setError(ACCESS_DENIED);
          setIsLoading(false);
          return;
        }

        const response = await getMe();
        setUser({ ...response.data.user, role: payload.role });
      } catch (error) {
        if (sessionIsOver(error)) {
          localStorage.removeItem('accessToken');
          localStorage.removeItem('refreshToken');
        } else {
          setError(CHECK_FAILED);
        }
      } finally {
        setIsLoading(false);
      }
    };

    checkAuth();
  }, []);

  const requestMagicLink = async (email: string, redirectUrl?: string) => {
    try {
      setError(null);
      const response = await apiClient.post('/auth/magic-link/request', {
        email,
        callbackUrl: window.location.origin,
        ...(redirectUrl ? { redirectUrl } : {}),
      });
      return { magicLink: response.data.magicLink };
    } catch (error: any) {
      throw new Error(
        error.response?.data?.error || 'Failed to send magic link'
      );
    }
  };

  const verifyMagicLink = async (token: string) => {
    try {
      setError(null);
      const response = await apiClient.post('/auth/magic-link/verify', {
        token,
      });

      // Law-firm accounts: no session yet, the 2FA step issues it.
      if (response.data.twoFactorRequired) {
        saveChallenge({
          challengeToken: response.data.challengeToken,
          challengeExpiresAt: response.data.challengeExpiresAt,
          email: response.data.user?.email ?? '',
          enrolmentRequired: !!response.data.enrolmentRequired,
        });
        return { twoFactorRequired: true };
      }

      const { user: userData, tokens } = response.data;
      const payload = decodeJwtPayload(tokens.accessToken);
      if (!payload || !isAppRole(payload.role)) {
        setError(ACCESS_DENIED);
        return {};
      }

      localStorage.setItem('accessToken', tokens.accessToken);
      localStorage.setItem('refreshToken', tokens.refreshToken);
      // The sign-in answer has no staff role; /auth/me does.
      const me = await apiClient
        .get('/auth/me')
        .then((r) => r.data.user)
        .catch(() => userData);
      setUser({ ...me, role: payload.role });
      return {};
    } catch (error: any) {
      // The status tells a refused link from a failed connection.
      throw Object.assign(
        new Error(
          error.response?.data?.error || 'Magic link verification failed'
        ),
        { status: error.response?.status as number | undefined }
      );
    }
  };

  const logout = () => {
    const accessToken = localStorage.getItem('accessToken');
    const refreshToken = localStorage.getItem('refreshToken');
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
    setUser(null);
    setError(null);
    // Tell the server with the tokens read above (the API client reads
    // them from localStorage, which is already cleared). The refresh token
    // goes in the body so logout also ends a session whose access token
    // has expired; _retry skips the client's refresh-and-redirect on 401.
    if (accessToken || refreshToken) {
      apiClient
        .post('/auth/logout', { refreshToken }, {
          headers: accessToken
            ? { Authorization: `Bearer ${accessToken}` }
            : {},
          _retry: true,
        } as AxiosRequestConfig & { _retry: boolean })
        .catch(() => {
          // Ignore errors on logout
        });
    }
  };

  const value: AuthContextType = {
    user,
    isLoading,
    isAuthenticated,
    error,
    requestMagicLink,
    verifyMagicLink,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
