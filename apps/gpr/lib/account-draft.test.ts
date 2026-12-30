import { describe, expect, it } from 'vitest';
import { draftToContinue } from './account-draft';

const claim = (
  id: string,
  status: 'draft' | 'submitted' | 'rejected',
  updatedAt: string,
  caseType?: 'drv_refund' | 'vbl_refund'
) => ({ id, status, updatedAt, caseType });

describe('draftToContinue', () => {
  it('nothing started → null (the page offers to start)', () => {
    expect(draftToContinue([])).toBeNull();
    expect(
      draftToContinue([claim('a', 'rejected', '2026-12-01T10:00:00Z')])
    ).toBeNull();
  });

  it('continues the draft touched last', () => {
    expect(
      draftToContinue([
        claim('old', 'draft', '2026-12-01T10:00:00Z', 'drv_refund'),
        claim('new', 'draft', '2026-12-20T10:00:00Z'),
        claim('sent', 'submitted', '2026-12-29T10:00:00Z', 'drv_refund'),
      ])
    ).toEqual({ id: 'new', count: 2 });
  });

  it('ignores a draft of another service', () => {
    expect(
      draftToContinue([
        claim('v', 'draft', '2026-12-20T10:00:00Z', 'vbl_refund'),
      ])
    ).toBeNull();
  });
});
