/** The status buttons of the admin (apps/admin/lib/claim-status-rules.ts). */
import { describe, expect, it } from 'vitest';
import {
  quickStatuses,
  statusBlock,
} from '../../../../apps/admin/lib/claim-status-rules';

describe('status buttons of a claim', () => {
  it('the list preview never completes or rejects a GPR claim', () => {
    const of = (caseType: string, status: string) =>
      quickStatuses({ caseType, status });
    expect(of('drv_refund', 'processing')).toEqual([]);
    expect(of('drv_refund', 'submitted')).toEqual(['processing']);
    for (const other of ['bav_cashout', 'vbl_refund']) {
      expect(of(other, 'processing')).toEqual(['completed', 'rejected']);
      expect(of(other, 'submitted')).toEqual(['processing']);
      expect(of(other, 'completed')).toEqual([]);
    }
  });

  it('the claim page blocks only the completion of a GPR claim', () => {
    expect(statusBlock('drv_refund', 'completed', false)).toContain('manager');
    expect(statusBlock('drv_refund', 'completed', true)).toBeNull();
    expect(statusBlock('drv_refund', 'processing', false)).toBeNull();
    expect(statusBlock('bav_cashout', 'completed', false)).toBeNull();
  });
});
