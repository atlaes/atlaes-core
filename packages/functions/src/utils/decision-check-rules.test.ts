/** Rules of the decision check; apps/admin has no test runner. */
import { expect, it } from 'vitest';
import {
  findingsMissing,
  openFindings,
} from '../../../../apps/admin/lib/decision-check-rules';

const f = (blocking: boolean, identity = false) => ({
  text: 'x',
  blocking,
  identity,
});

it('notes do not hold the publication, conflicts need a reason', () => {
  expect(findingsMissing([], '', false)).toBeNull();
  expect(findingsMissing([f(false)], '', false)).toBeNull();
  expect(findingsMissing([f(true)], ' ', false)).toContain('Write down');
  expect(findingsMissing([f(true)], 'Checked', false)).toBeNull();
});

it('another name or number is for a manager', () => {
  expect(findingsMissing([f(true, true)], 'Checked', false)).toContain(
    'manager'
  );
  expect(findingsMissing([f(true, true)], 'Checked', true)).toBeNull();
});

it('a missing decision date has to be entered, a reason does not help', () => {
  const noDate = { ...f(true), code: 'no_date' };
  for (const manager of [false, true])
    expect(findingsMissing([noDate], 'Checked', manager)).toContain(
      'decision date'
    );
  expect(openFindings([noDate, f(false)], '')).toHaveLength(2);
  expect(openFindings([noDate, f(false)], '2026-12-01')).toEqual([f(false)]);
});
