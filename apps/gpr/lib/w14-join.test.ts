/**
 * Wave 14 (handovers of 30 December 2026): what the five lanes have to agree
 * on once they are on one branch. Each lane tests its own page; this file
 * tests the seams between them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GUIDE_ANCHOR_ALIASES,
  GUIDE_BODY_HTML,
} from '@/content/articles/how-to-get-a-german-pension-refund';
import { PRICING_TERMS } from '@/content/pricing-terms';
import { t } from '@/content/tokens';
import { PERIODS } from './refund-estimate';

const root = join(__dirname, '..');
const GUIDE = '/post/how-to-get-a-german-pension-refund';

/** Source files that can hold a link, tests and generated output left out. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(tsx?|json|js)$/.test(name) && !/\.test\.tsx?$/.test(name))
      out.push(path);
  }
  return out;
}

describe('wave 14: the lanes agree', () => {
  it('states the service fee once (price list and structured data)', () => {
    expect(t('FEE-01.rate')).toBe(PRICING_TERMS.rate);
    expect(t('FEE-01.cap')).toBe(PRICING_TERMS.cap);
  });

  it('shows the 2027 ceiling the calculator calculates with', () => {
    const row = PERIODS.find(([from]) => from === 2027);
    expect(row).toBeDefined();
    expect(t('STAT-2026.ceiling2027')).toBe(
      `€${row![5].toLocaleString('en-US')}`
    );
  });

  it('every link into the complete guide lands on a heading or an alias', () => {
    const ids = new Set(
      [...GUIDE_BODY_HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
    );
    Object.keys(GUIDE_ANCHOR_ALIASES).forEach((old) => ids.add(old));
    const found: string[] = [];
    const missing: string[] = [];
    for (const dir of ['app', 'components', 'content', 'lib']) {
      for (const file of sources(join(root, dir))) {
        const text = readFileSync(file, 'utf8');
        const re = new RegExp(`${GUIDE}#([A-Za-z0-9_-]+)`, 'g');
        for (const m of text.matchAll(re)) {
          found.push(m[1]);
          if (!ids.has(m[1]))
            missing.push(`${file.slice(root.length)} #${m[1]}`);
        }
      }
    }
    // India (survivors), the FAQ page (three answers) and Rules by Country.
    expect(found).toEqual(
      expect.arrayContaining(['ki5ea8658', '71ql429222', 'i26kv8953'])
    );
    expect(missing).toEqual([]);
  });
});
