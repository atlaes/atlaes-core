import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PAGE_TITLES } from './page-titles';

const root = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)
        ? [join(dir, e.name)]
        : []
  );
}

it('client pages carry the product name in the marketing pattern', () => {
  expect(PAGE_TITLES.default).toBe('Germany Pension Refund');
  expect(PAGE_TITLES.signIn).toBe('Sign in | Germany Pension Refund');
});

it('the old name "GPR Refund" is shown nowhere', () => {
  const hits = ['app', 'components', 'lib', 'content']
    .flatMap(sources)
    .filter((f) => readFileSync(join(root, f), 'utf8').includes('GPR Refund'));
  expect(hits).toEqual([]);
});
