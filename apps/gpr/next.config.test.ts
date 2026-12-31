import { readdirSync } from 'fs';
import { createRequire } from 'module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const config = load('./next.config.js');
// The matcher Next.js itself uses for `source`.
const { pathToRegexp } = load('next/dist/compiled/path-to-regexp');

type Rule = { source: string; headers: { key: string; value: string }[] };

async function headersOf(path: string): Promise<Record<string, string>> {
  const rules: Rule[] = await config.headers();
  return Object.fromEntries(
    rules
      .filter((r) => pathToRegexp(r.source).test(path))
      .flatMap((r) => r.headers.map((h) => [h.key, h.value]))
  );
}

const NO_FRAME = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
};
/** Folders of app/ that anybody may open, so a partner may frame them. */
const PUBLIC = ['(marketing)', 'auth', 'check'];

afterEach(() => vi.unstubAllEnvs());

describe.each(['', '1'])('frame protection, NEXT_PUBLIC_NOINDEX=%j', (flag) => {
  it.each([
    '/account',
    '/account/documents',
    '/account/payout/release/sign',
    '/claims',
    '/claims/new',
    '/claims/11111111-2222-4333-8444-555555555555',
    '/dashboard',
    '/staff-view',
  ])('%s cannot be framed', async (path) => {
    vi.stubEnv('NEXT_PUBLIC_NOINDEX', flag);
    expect(await headersOf(path)).toMatchObject(NO_FRAME);
  });

  it.each([
    '/',
    '/check/2-step',
    '/check/3-step',
    '/refund-calculator',
    '/creet',
    '/refundsib',
    '/auth',
    '/accounts-of-clients',
  ])('%s stays embeddable', async (path) => {
    vi.stubEnv('NEXT_PUBLIC_NOINDEX', flag);
    const headers = await headersOf(path);
    expect(headers).not.toHaveProperty('Content-Security-Policy');
    expect(headers).not.toHaveProperty('X-Frame-Options');
  });
});

it('covers every folder of the app that is not public', async () => {
  const folders = readdirSync(new URL('./app', import.meta.url), {
    withFileTypes: true,
  })
    .filter((f) => f.isDirectory() && !PUBLIC.includes(f.name))
    .map((f) => f.name);
  expect(folders).toContain('account');
  for (const name of folders)
    expect(await headersOf(`/${name}`), name).toMatchObject(NO_FRAME);
});

it('keeps the noindex header next to it', async () => {
  vi.stubEnv('NEXT_PUBLIC_NOINDEX', '1');
  expect(await headersOf('/account')).toMatchObject({
    ...NO_FRAME,
    'X-Robots-Tag': 'noindex, nofollow',
  });
  expect(await headersOf('/')).toEqual({
    'X-Robots-Tag': 'noindex, nofollow',
  });
});
