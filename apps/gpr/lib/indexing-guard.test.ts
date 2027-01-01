/**
 * scripts/gpr-indexing.sh, the guard of the production workflow: search
 * engines may list the public host only. The smoke check runs against a
 * stand-in for curl; nothing here uses the network.
 */
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SITE_URL } from '@/content/registries/links';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const PUBLIC_HOST = new URL(SITE_URL).host;
const TEST_HOST = 'new.germanypensionrefund.com';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gpr-indexing-'));
  // Answers by the last argument, the address. The first FAKE_BAD_TRIES
  // tries get no answer, or the page without what the check looks for.
  writeFileSync(
    join(dir, 'curl'),
    `#!/usr/bin/env bash
if [ "$(wc -l < "$FAKE_SLEEPS")" -lt "\${FAKE_BAD_TRIES:-0}" ]; then
  [ -n "$FAKE_STALE_HEADERS" ] || exit 22
  FAKE_HEADERS=$FAKE_STALE_HEADERS
fi
case "\${@: -1}" in
  */robots.txt) printf '%s' "$FAKE_ROBOTS" ;;
  */sitemap.xml) printf '%s' "$FAKE_SITEMAP" ;;
  *) printf '%s' "$FAKE_HEADERS" ;;
esac
`,
    { mode: 0o755 }
  );
  // Notes the wait instead of waiting.
  writeFileSync(
    join(dir, 'sleep'),
    '#!/usr/bin/env bash\necho "$1" >> "$FAKE_SLEEPS"\n',
    { mode: 0o755 }
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(mode: string, env: Record<string, string>) {
  const sleeps = join(dir, 'sleeps');
  writeFileSync(sleeps, '');
  const r = spawnSync('bash', [join(root, 'scripts/gpr-indexing.sh'), mode], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_SLEEPS: sleeps,
      ...env,
    } as NodeJS.ProcessEnv,
  });
  const waits = readFileSync(sleeps, 'utf8').split('\n').filter(Boolean);
  return { ok: r.status === 0, out: r.stdout + r.stderr, waits };
}

describe('before the deploy', () => {
  it('refuses indexing on the test host', () => {
    const r = run('config', {
      GPR_HOST: TEST_HOST,
      GPR_ALLOW_INDEXING: 'true',
    });
    expect(r.ok).toBe(false);
    expect(r.out).toContain('::error::');
  });

  it('accepts the launch step: public host and indexing together', () => {
    expect(
      run('config', { GPR_HOST: PUBLIC_HOST, GPR_ALLOW_INDEXING: 'true' })
    ).toEqual({ ok: true, out: '', waits: [] });
  });

  it('accepts the test phase', () => {
    expect(
      run('config', { GPR_HOST: TEST_HOST, GPR_ALLOW_INDEXING: '' })
    ).toEqual({ ok: true, out: '', waits: [] });
  });

  it('only warns while the public host is still hidden', () => {
    const r = run('config', { GPR_HOST: PUBLIC_HOST, GPR_ALLOW_INDEXING: '' });
    expect(r.ok).toBe(true);
    expect(r.out).toContain('::warning::');
  });
});

const HIDDEN = {
  FAKE_HEADERS: 'HTTP/2 200\r\nx-robots-tag: noindex, nofollow\r\n\r\n',
  FAKE_ROBOTS: 'User-Agent: *\nDisallow: /\n\n',
  FAKE_SITEMAP: '<urlset>\n</urlset>\n',
};
const OPEN = {
  FAKE_HEADERS: 'HTTP/2 200\r\ncontent-type: text/html\r\n\r\n',
  FAKE_ROBOTS: `User-Agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`,
  FAKE_SITEMAP: `<urlset>\n<url><loc>${SITE_URL}/</loc></url>\n</urlset>\n`,
};

describe('after the deploy', () => {
  const launched = { GPR_HOST: PUBLIC_HOST, GPR_ALLOW_INDEXING: 'true' };
  const testing = { GPR_HOST: TEST_HOST, GPR_ALLOW_INDEXING: '' };

  it('passes when the site is as the setting says', () => {
    expect(run('smoke', { ...launched, ...OPEN }).ok).toBe(true);
    expect(run('smoke', { ...testing, ...HIDDEN }).ok).toBe(true);
  });

  it.each(Object.keys(OPEN) as (keyof typeof OPEN)[])(
    'finds one wrong answer: %s',
    (key) => {
      expect(
        run('smoke', { ...launched, ...OPEN, [key]: HIDDEN[key] }).ok
      ).toBe(false);
      expect(run('smoke', { ...testing, ...HIDDEN, [key]: OPEN[key] }).ok).toBe(
        false
      );
    }
  );

  it('does not wait when the first answer is right', () => {
    expect(run('smoke', { ...launched, ...OPEN }).waits).toEqual([]);
  });

  it.each([
    ['no answer', {}],
    ['a cached old answer', { FAKE_STALE_HEADERS: HIDDEN.FAKE_HEADERS }],
  ])('%s: passes when the fifth try is right', (_name, stale) => {
    const r = run('smoke', {
      ...launched,
      ...OPEN,
      ...stale,
      FAKE_BAD_TRIES: '4',
    });
    expect(r.ok).toBe(true);
    expect(r.out).not.toContain('::error::');
    expect(r.waits).toEqual(['15', '15', '15', '15']);
  });

  it.each([
    ['no answer', {}],
    ['a cached old answer', { FAKE_STALE_HEADERS: HIDDEN.FAKE_HEADERS }],
  ])('%s: fails when the fifth try is still wrong', (_name, stale) => {
    const r = run('smoke', {
      ...launched,
      ...OPEN,
      ...stale,
      FAKE_BAD_TRIES: '5',
    });
    expect(r.ok).toBe(false);
    expect(r.out.match(/::error::/g)).toHaveLength(1);
    expect(r.waits).toHaveLength(4);
  });
});

it('the production workflow runs both checks with the setting', () => {
  const steps = readFileSync(
    join(root, '.github/workflows/deploy-production.yml'),
    'utf8'
  ).split('      - name: ');
  const step = (name: string) => steps.find((s) => s.startsWith(name)) ?? '';
  for (const [name, mode] of [
    ['Check production configuration', 'config'],
    ['Smoke test', 'smoke'],
  ]) {
    expect(step(name)).toContain(`bash scripts/gpr-indexing.sh ${mode} ||`);
    expect(step(name)).toContain(
      'GPR_ALLOW_INDEXING: ${{ vars.GPR_ALLOW_INDEXING }}'
    );
  }
});
