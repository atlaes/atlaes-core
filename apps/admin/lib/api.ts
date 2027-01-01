import axios from 'axios';
import { paymentSignIn, paymentTarget } from './summitfx-portal-rules';
import { sessionIsOver } from './session';

/** Shown by components/AccountNumberNotice. */
export const ACCOUNT_NUMBER_REMOVED = 'account-number-removed';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const apiClient = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Attach auth token to requests
apiClient.interceptors.request.use(
  (config) => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('accessToken');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Handle token refresh on 401
apiClient.interceptors.response.use(
  (response) => {
    // The server blanked an account number in a reason or note.
    if (response.data?.accountNumberRemoved && typeof window !== 'undefined')
      window.dispatchEvent(new Event(ACCOUNT_NUMBER_REMOVED));
    return response;
  },
  async (error) => {
    const originalRequest = error.config;

    // Law-firm portal: the session lacks the second factor (admin opening
    // the portal, or an old token) → two-factor step, then back here.
    if (
      error.response?.status === 403 &&
      error.response?.data?.code === 'two_factor_required' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/auth/portal-sign-in') &&
      !window.location.pathname.startsWith('/auth/payment-sign-in')
    ) {
      const path = window.location.pathname;
      window.location.href = paymentTarget(path)
        ? paymentSignIn(path)
        : `/auth/portal-sign-in?next=${encodeURIComponent(path)}`;
    }

    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (refreshToken) {
          const response = await axios.post(
            `${API_BASE_URL}/api/auth/refresh`,
            { refreshToken }
          );

          const { tokens } = response.data;
          localStorage.setItem('accessToken', tokens.accessToken);
          localStorage.setItem('refreshToken', tokens.refreshToken);

          originalRequest.headers.Authorization = `Bearer ${tokens.accessToken}`;
          return apiClient(originalRequest);
        }
      } catch (refreshError) {
        if (!sessionIsOver(refreshError)) return Promise.reject(refreshError);
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        if (typeof window !== 'undefined') {
          // The law firm signs in on its own page, and comes back here.
          const path = window.location.pathname;
          window.location.href = /^\/portal(\/|$)/.test(path)
            ? `/auth/portal-sign-in?next=${encodeURIComponent(path)}&reason=expired`
            : paymentTarget(path)
              ? paymentSignIn(path, 'expired')
              : '/';
        }
      }
    }

    return Promise.reject(error);
  }
);

export default apiClient;
