import { describe, expect, it } from 'vitest';
import { mustConfirmNothingSent, undoProblem } from './wrong-assignment';

const fine = {
  status: 'open',
  paidLines: 0,
  onwardTransferDate: null,
  returnOpen: false,
  returnShortfallEur: null,
  risk: null,
  laterPayout: false,
  invoicePaid: false,
  smallRefundSettled: false,
};

describe('taking a payment back', () => {
  it('is possible while nothing was sent or settled', () => {
    expect(undoProblem(fine)).toBeNull();
    expect(undoProblem({ ...fine, status: 'signed' })).toBeNull();
  });

  it.each([
    ['already_undone', { status: 'cancelled', paidLines: 1 }],
    ['transfer_open', { risk: 'A report is open', paidLines: 1 }],
    ['return_open', { returnOpen: true, paidLines: 1 }],
    ['return_short', { returnShortfallEur: '12.00' }],
    ['execution_begun', { paidLines: 1 }],
    ['execution_begun', { onwardTransferDate: '2026-12-01' }],
    ['small_refund_settled', { smallRefundSettled: true }],
    ['later_payout', { laterPayout: true }],
    ['invoice_paid', { invoicePaid: true }],
  ])('%s: %o', (code, over) => {
    const problem = undoProblem({ ...fine, ...over });
    expect(problem?.code).toBe(code);
    expect(problem?.text.length).toBeGreaterThan(10);
  });

  it('needs the word of a manager once a transfer is possible', () => {
    const r = { status: 'open', assignmentStopUncertain: false };
    expect(mustConfirmNothingSent(r, 0)).toBe(false);
    expect(mustConfirmNothingSent(r, 1)).toBe(true);
    expect(mustConfirmNothingSent(r, 0, 1)).toBe(true);
    expect(mustConfirmNothingSent({ ...r, status: 'signed' }, 0)).toBe(true);
    expect(
      mustConfirmNothingSent({ ...r, assignmentStopUncertain: true }, 0)
    ).toBe(true);
  });
});
