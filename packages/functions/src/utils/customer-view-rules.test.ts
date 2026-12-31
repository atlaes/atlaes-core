/** The managers' log of the staff view (apps/admin has no test runner). */
import { expect, it } from 'vitest';
import { customerViewState } from '../../../../apps/admin/lib/customer-view-rules';

it('says what became of a view', () => {
  const now = new Date('2026-12-31T10:00:00Z');
  const v = {
    openedAt: '2026-12-31T09:50:00Z',
    endedAt: null,
    expiresAt: '2026-12-31T10:05:00Z',
  };
  expect(customerViewState(v, now)).toBe('Open now');
  expect(
    customerViewState({ ...v, expiresAt: '2026-12-31T10:00:00Z' }, now)
  ).toBe('Ended after 15 minutes');
  expect(
    customerViewState({ ...v, endedAt: '2026-12-31T09:55:00Z' }, now)
  ).toBe('Ended by the viewer');
  expect(customerViewState({ ...v, openedAt: null }, now)).toBe('Not opened');
});
