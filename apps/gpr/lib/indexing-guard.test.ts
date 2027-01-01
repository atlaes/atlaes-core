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
  // Answers by the last argument, the address.
  writeFileSync(
    join(dir, 'curl'),
    `#!/usr/bin/env bash
[ -n "$FAKE_DOWN" ] && exit 22
case "\${@: -1}" in
  */robots.txt) printf '%s' "$FAKE_ROBOTS" ;;
  */sitemap.xml) printf '%s' "$FAKE_SITEMAP" ;;
  *) printf '%s' "$FAKE_HEADERS" ;;
esac
`,
    { mode: 0o755 }
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(mode: string, env: Record<string, string>) {
  const r = spawnSync('bash', [join(root, 'scripts/gpr-indexing.sh'), mode], {
    encoding: 'utf8',
    env: { PATH: `${dir}:${process.env.PATH}`, ...env } as NodeJS.ProcessEnv,
  });
  return { ok: r.status === 0, out: r.stdout + r.stderr };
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
    ).toEqual({ ok: true, out: '' });
  });

  it('accepts the test phase', () => {
    expect(
      run('config', { GPR_HOST: TEST_HOST, GPR_ALLOW_INDEXING: '' })
    ).toEqual({ ok: true, out: '' });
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

  it('fails when the site does not answer', () => {
    expect(run('smoke', { ...launched, ...OPEN, FAKE_DOWN: '1' }).ok).toBe(
      false
    );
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
