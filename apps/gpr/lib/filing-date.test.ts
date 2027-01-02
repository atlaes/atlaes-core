import { describe, expect, it } from 'vitest';
import { filingDateIsNear, RESULT_COPY } from '@/lib/eligibility-rules';

describe('the reminder before the filing date', () => {
  const april = { year: 2027, month: 4 };

  it('two months before is promised only while that day is ahead', () => {
    expect(filingDateIsNear(april, new Date('2027-02-01T12:00:00Z'))).toBe(
      false
    );
    expect(filingDateIsNear(april, new Date('2027-02-02T12:00:00Z'))).toBe(
      true
    );
  });

  it('names no lead time once it has passed', () => {
    const c = RESULT_COPY.proceedFromDate;
    for (const text of [c.optIn, c.done]) {
      expect(text('1 April 2027', false)).toContain('two months before');
      expect(text('1 April 2027', true)).not.toContain('two months');
    }
  });
});
