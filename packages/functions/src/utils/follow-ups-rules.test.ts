import { expect, it } from 'vitest';
import {
  caseReference,
  defaultFollowUpList,
} from '../../../../apps/admin/lib/follow-ups-rules';

it('opens the client updates for a case manager, else the office list', () => {
  expect(defaultFollowUpList('case_manager')).toBe('client');
  for (const role of ['manager', 'caller', undefined])
    expect(defaultFollowUpList(role)).toBe('office');
});

it('tells claims of the same name apart', () => {
  expect(caseReference({ claimId: 'abcdef12-3456', lawFirmRef: null })).toBe(
    'Claim abcdef12'
  );
  expect(caseReference({ claimId: 'abcdef12', lawFirmRef: '1-26' })).toBe(
    'AZ 1-26'
  );
});
