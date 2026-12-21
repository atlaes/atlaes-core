import { describe, expect, it } from 'vitest';
import type { PayoutTransfer } from '@/lib/payout-api';
import { releaseTitle } from './PayoutFrame';
import { historyStatus } from './status';

const transfer = (o: Partial<PayoutTransfer>) =>
  ({
    stage: 'queued',
    receiptStatus: null,
    parts: [],
    delay: null,
    ...o,
  }) as PayoutTransfer;

describe('refund history (Figma G14)', () => {
  it('says what the client still has to do', () => {
    expect(historyStatus({ open: 'review', transfer: null }).label).toBe(
      'Review'
    );
    expect(historyStatus({ open: 'release', transfer: null }).label).toBe(
      'To sign'
    );
  });

  it('calls a payout paid only once all of it was sent', () => {
    const label = (o: Partial<PayoutTransfer>) =>
      historyStatus({ open: null, transfer: transfer(o) }).label;
    expect(label({})).toBe('In progress');
    expect(label({ stage: 'part_sent' })).toBe('In progress');
    expect(label({ stage: 'sent' })).toBe('Paid');
    expect(label({ stage: 'sent', receiptStatus: 'confirmed' })).toBe('Paid');
    expect(label({ stage: 'sent', receiptStatus: 'not_received' })).toBe(
      'Being checked'
    );
  });

  it('names the additional refund in the task title', () => {
    expect(releaseTitle(2)).toMatch(/^Release your refund · Step 2 of 4/);
    expect(releaseTitle(2, true)).toMatch(/^Release your additional refund ·/);
  });
});
