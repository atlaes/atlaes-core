import { describe, expect, it } from 'vitest';
import { notReturnedText } from './copy';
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

describe('a transfer that came back short (handover ch. 09)', () => {
  it('names the new amount, the old one and why', () => {
    expect(notReturnedText({ amountEur: 27_450, notReturnedEur: 50 })).toMatch(
      /€27,450\.00 instead of €27,500\.00.*€50\.00 of it did not come back.*bank charges/
    );
  });
  it('says nothing when nothing is missing', () => {
    expect(notReturnedText({ amountEur: 100 })).toBeNull();
    expect(notReturnedText({ amountEur: 100, notReturnedEur: 0 })).toBeNull();
  });
});
