/** Rules of the decision check; apps/admin has no test runner. */
import { expect, it } from 'vitest';
import { findingsMissing } from '../../../../apps/admin/lib/decision-check-rules';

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
