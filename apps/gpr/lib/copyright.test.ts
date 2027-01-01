import { createRequire } from 'module';
import { afterEach, expect, it, vi } from 'vitest';

const CONFIG = '../next.config.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('the footer names the year of the build', async () => {
  vi.useFakeTimers({ now: new Date('2031-06-15T12:00:00Z') });
  const load = createRequire(import.meta.url);
  delete load.cache[load.resolve(CONFIG)];
  const { BUILD_YEAR } = load(CONFIG).env;
  expect(BUILD_YEAR).toBe('2031');

  // A page served the year after the build keeps the year of the build.
  vi.setSystemTime(new Date('2032-06-15T12:00:00Z'));
  vi.stubEnv('BUILD_YEAR', BUILD_YEAR);
  vi.resetModules();
  const { COPYRIGHT } = await import('@/content/site');
  expect(COPYRIGHT).toBe('© 2031 Germany Pension Refund');
});
