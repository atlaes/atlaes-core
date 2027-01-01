import { expect, it, vi } from 'vitest';

vi.mock('@/components/eligibility/EligibilityContainer', () => ({
  default: () => null,
}));

const pages = {
  '/check/2-step': () => import('@/app/check/2-step/page'),
  '/check/3-step': () => import('@/app/check/3-step/page'),
  '/auth': () => import('@/app/auth/layout'),
};

it.each(Object.entries(pages))(
  '%s stays out of search engines',
  async (_path, load) => {
    expect((await load()).metadata.robots).toEqual({
      index: false,
      follow: true,
    });
  }
);

it('search engines may open these pages to read that', async () => {
  vi.stubEnv('NEXT_PUBLIC_NOINDEX', '');
  const robots = (await import('@/app/robots')).default();
  expect(robots.rules).toEqual({ userAgent: '*', allow: '/' });
  vi.unstubAllEnvs();
});
