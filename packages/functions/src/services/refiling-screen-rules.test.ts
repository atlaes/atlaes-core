/** Texts and rules of the refiling card in the staff admin. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  filingTitle,
  refilingStep,
  releaseSettingReady,
  reviewReady,
  showRefilingCard,
  takeBackReady,
} from '../../../../apps/admin/lib/refiling-rules';

const first = { number: 1, filedOn: '2026-01-05' };
const second = { number: 2, filedOn: '2026-12-01' };

describe('refiling card', () => {
  it('stays away from a claim with one application and no plan', () => {
    const show = (
      filings: object[],
      refiling: { version: number } | null,
      on = true
    ) => showRefilingCard({ filings, refiling, releaseEnabled: on });
    expect(show([], null)).toBe(false);
    expect(show([first], null)).toBe(false);
    expect(show([first], { version: 0 })).toBe(true);
    expect(show([first, second], null)).toBe(true);
    // Switched off: a plan alone is not shown, what exists is.
    expect(show([first], { version: 0 }, false)).toBe(false);
    expect(show([first], { version: 4 }, false)).toBe(true);
    expect(show([first, second], null, false)).toBe(true);
  });

  it('says from which application the time counts', () => {
    expect(filingTitle(first, [first])).toBe('First application');
    expect(filingTitle(first, [first, second])).toBe('First application');
    expect(filingTitle(second, [first, second])).toBe(
      'Application 2 (processing time counts from here)'
    );
    expect(refilingStep({ state: 'released' })).toBe('with_firm');
    expect(refilingStep({ state: 'filed' })).toBe('filed');
    expect(refilingStep({ state: 'preparing' })).toBe('prepare');
  });

  it('asks for what the server asks for', () => {
    expect(reviewReady(undefined, 'x')).toBe(false);
    expect(reviewReady('none', '')).toBe(true);
    expect(reviewReady('insured_abroad', ' ')).toBe(false);
    expect(reviewReady('insured_abroad', 'Insurance ended')).toBe(true);
    const reason = { reason: 'Wrong file', firmDidNotPost: false };
    expect(takeBackReady(reason, null)).toBe(true);
    expect(takeBackReady(reason, '2026-12-01T10:00:00Z')).toBe(false);
    expect(
      takeBackReady({ ...reason, firmDidNotPost: true }, '2026-12-01')
    ).toBe(true);
    expect(releaseSettingReady({ releaseEnabled: true, letterText: ' ' })).toBe(
      false
    );
    expect(releaseSettingReady({ releaseEnabled: false, letterText: '' })).toBe(
      true
    );
  });
});

/** `/api/law-firm` would answer for every path below it that it catches. */
it('the refilings of the firm are mounted before /api/law-firm', () => {
  const lines = readFileSync(join(__dirname, '../index.ts'), 'utf8').split(
    '\n'
  );
  const mountOf = (path: string) =>
    lines.findIndex((l) => l.trim().startsWith(`app.route('${path}',`));
  const own = mountOf('/api/law-firm/refilings');
  expect(own).toBeGreaterThan(-1);
  expect(own).toBeLessThan(mountOf('/api/law-firm'));
});
