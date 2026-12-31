import { describe, expect, it } from 'vitest';
import {
  moneyBackProblem,
  mustConfirmNothingSent,
  undoProblem,
} from './wrong-assignment';

const fine = {
  status: 'open',
  paidLines: 0,
  onwardTransferDate: null,
  returnOpen: false,
  returnShortfallEur: null,
  returnedToSender: false,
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
    ['return_to_sender', { returnedToSender: true }],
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

describe('the money is back: take it off this case', () => {
  const back = {
    leg: 'line' as const,
    sentEur: '1000.00',
    location: 'law_firm' as const,
    returnedAmount: '1000.00',
    atlaesError: false,
    checkedAt: new Date(),
    closedAt: null,
    outcome: null,
  };
  const ok = {
    ...fine,
    status: 'signed',
    returnOpen: true,
    stopped: true,
    oldProcess: null,
    paidTwice: false,
    back,
    paidEur: 0,
  };

  it('is possible when all of it is with the law firm', () => {
    expect(moneyBackProblem(ok)).toBeNull();
    // The fee and its invoice are settled by a task.
    expect(
      moneyBackProblem({ ...ok, paidLines: 1, invoicePaid: true })
    ).toBeNull();
  });

  it.each([
    ['already_undone', { status: 'cancelled' }],
    ['not_stopped', { stopped: false }],
    ['old_process_open', { oldProcess: 'On the list' }],
    ['paid_twice', { paidTwice: true }],
    ['transfer_open', { risk: 'A report is open' }],
    ['no_return', { back: null }],
    ['return_unchecked', { back: { ...back, checkedAt: null } }],
    ['return_unchecked', { back: { ...back, location: 'unknown' as const } }],
    ['return_unchecked', { back: { ...back, location: 'summitfx' as const } }],
    ['later_payout', { laterPayout: true }],
    ['small_refund_settled', { smallRefundSettled: true }],
  ])('%s: %o', (code, over) => {
    expect(moneyBackProblem({ ...ok, ...over })?.code).toBe(code);
  });

  it.each([
    [
      '12.00',
      {
        back: { ...back, returnedAmount: '988.00' },
        returnShortfallEur: '12.00',
      },
    ],
    // ATLAES would cover it, but the money itself is not there.
    [
      '12.00',
      { back: { ...back, returnedAmount: '988.00', atlaesError: true } },
    ],
    // An earlier return that came back short.
    ['7.50', { returnShortfallEur: '7.50' }],
    // Another transfer of this payout is still out.
    ['400.00', { paidEur: 400, paidLines: 1 }],
  ])('names the EUR %s that are missing', (amount, over) => {
    const problem = moneyBackProblem({ ...ok, ...over });
    expect(problem?.code).toBe('return_short');
    expect(problem?.text).toContain(`EUR ${amount}`);
  });
});
