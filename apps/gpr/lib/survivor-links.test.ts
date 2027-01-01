import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import article from '@/content/articles/german-widow-pension';

const LABEL = 'Start the survivor check →';
/** Every link or button of the article with this label. */
function targets(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(targets);
  if (!v || typeof v !== 'object') return [];
  const o = v as Record<string, unknown>;
  const own =
    typeof o.href === 'string' && (o.x === LABEL || o.label === LABEL)
      ? [o.href]
      : [];
  return [...own, ...Object.values(o).flatMap(targets)];
}

it('the survivor buttons lead to the contact page, not the own-claim check', () => {
  expect(targets(article)).toEqual(Array(3).fill('/contact-us'));
});

it('building the article again does not bring the old link back', () => {
  const script = readFileSync(
    new URL('../scripts/build-guides.mjs', import.meta.url),
    'utf8'
  );
  expect(script).toContain("'/get-your-refund?case=survivor': '/contact-us'");
  expect(script).not.toMatch(/href: '\/get-your-refund\?case=survivor'/);
});
