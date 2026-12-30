import { describe, expect, it } from 'vitest';
import { sameDecision, type DecisionLetter } from './decision-copies';

const letter = (over: Partial<DecisionLetter> = {}): DecisionLetter => ({
  sha: null,
  decisionDate: '2026-12-01',
  az: ['06303-26'],
  amountEur: 1000,
  ...over,
});

describe('the same decision', () => {
  it('is the same file, or the same date and Aktenzeichen', () => {
    expect(sameDecision(letter(), letter({ az: ['06303 / 26'] }))).toBe(true);
    expect(
      sameDecision(
        letter({ sha: 'a', decisionDate: null, az: [] }),
        letter({ sha: 'a' })
      )
    ).toBe(true);
  });

  it('is never assumed when something differs or is not known', () => {
    for (const other of [
      { decisionDate: '2026-12-15' },
      { decisionDate: null },
      { az: ['999-26'] },
      { az: [] },
      { amountEur: 250 },
    ])
      expect(
        sameDecision(letter({ sha: 'a' }), letter({ sha: 'b', ...other }))
      ).toBe(false);
    const unread = letter({ decisionDate: null, az: [] });
    expect(sameDecision(unread, unread)).toBe(false);
  });
});
