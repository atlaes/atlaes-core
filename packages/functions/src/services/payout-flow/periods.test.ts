import { describe, expect, it } from 'vitest';
import { checkPeriods } from './periods';

const row = (contributionsEur: number | null, from = '2019-03-01') => ({
  from,
  to: '2019-12-31',
  entgeltEur: 10000,
  contributionsEur,
});

describe('checkPeriods', () => {
  it('accepts rows that add up to the approved amount to the cent', () => {
    expect(checkPeriods([row(930), row(1209), row(2111)], 4250)).toBe('ok');
    expect(checkPeriods([row(0.1), row(0.2)], 0.3)).toBe('ok');
  });

  it('sends a different total to staff', () => {
    expect(checkPeriods([row(930), row(1209)], 4250)).toBe('check');
    expect(checkPeriods([row(4250.01)], 4250)).toBe('check');
  });

  it('sends incomplete rows or a missing amount to staff', () => {
    expect(checkPeriods([row(4250), row(null)], 4250)).toBe('check');
    expect(checkPeriods([row(4250, '2020-01-01')], 4250)).toBe('check');
    expect(checkPeriods([row(4250)], null)).toBe('check');
  });

  it('has nothing to check without rows', () => {
    expect(checkPeriods([], 4250)).toBe('none');
  });
});
