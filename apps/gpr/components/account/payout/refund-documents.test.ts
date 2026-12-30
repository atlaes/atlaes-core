import { describe, expect, it } from 'vitest';
import { refundDocumentLabel } from './RefundDocuments';

describe('refund documents (handover ch. 08)', () => {
  it('names the summary after the way the refund was paid', () => {
    expect(refundDocumentLabel({ kind: 'summary' }, 'payment')).toBe(
      'Payment Summary'
    );
    expect(refundDocumentLabel({ kind: 'summary' }, 'exchange_payment')).toBe(
      'Exchange & Payment Summary'
    );
  });
  it('names the other documents the same for every payout', () => {
    expect(refundDocumentLabel({ kind: 'decision' }, null)).toBe(
      'Official decision'
    );
    expect(refundDocumentLabel({ kind: 'instruction' }, null)).toBe(
      'Signed payment instruction'
    );
    expect(refundDocumentLabel({ kind: 'confirmation' }, null)).toBe(
      'Confirmation of Pension Refund and Transfer of Funds'
    );
  });
});
