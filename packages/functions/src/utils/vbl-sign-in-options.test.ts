/** The sign-in page of CompanyPension (apps/vbl) offers only what works. */
import { createRequire } from 'module';
import { expect, it, vi } from 'vitest';
import auth from '../routes/auth';
import { APPLE_SIGN_IN_AVAILABLE } from '../../../../apps/vbl/lib/sign-in-options';
import { LoginForm } from '../../../../apps/vbl/components/auth/LoginForm';

vi.mock('../../../../apps/vbl/contexts/AuthContext', () => ({
  useAuth: () => ({ requestMagicLink: vi.fn(), verifyMagicLink: vi.fn() }),
}));
vi.mock('../../../../apps/vbl/lib/api', () => ({ apiClient: {} }));

// React belongs to the app, not to this package.
const load = createRequire(
  new URL('../../../../apps/vbl/package.json', import.meta.url)
);
const { createElement } = load('react');
const { renderToStaticMarkup } = load('react-dom/server');

const backendHas = (path: string) =>
  auth.routes.some((r) => r.method === 'GET' && r.path === path);

it('Apple is offered exactly when the backend can start it', () => {
  expect(APPLE_SIGN_IN_AVAILABLE).toBe(backendHas('/apple/authorize'));
  const html = renderToStaticMarkup(createElement(LoginForm));
  expect(html.includes('Continue with Apple')).toBe(APPLE_SIGN_IN_AVAILABLE);
});

it('e-mail and Google stay', () => {
  const html = renderToStaticMarkup(createElement(LoginForm));
  expect(html).toContain('Continue with email');
  expect(html).toContain('Continue with Google');
  expect(backendHas('/google/authorize')).toBe(true);
});
