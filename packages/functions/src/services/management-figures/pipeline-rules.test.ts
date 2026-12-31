/** What an open order is still expected to bring. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FEE_CONFIG } from '../drv-pack/fee';
import {
  estimateOf,
  pipelineFigures,
  pipelineOrder,
  type OrderFacts,
  type ReceiptFacts,
} from './pipeline-rules';

const TODAY = '2026-12-29';
const terms = {
  fee: DEFAULT_FEE_CONFIG,
  taxRatePercent: 19,
  invoicedPart: 'atlaes_share' as const,
};
const order = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  claimId: 'c1',
  claimant: 'Mei Q',
  caseRef: null,
  orderedOn: '2026-10-01',
  group: 'active',
  fileFrom: null,
  direct: false,
  deregistration: false,
  staff: null,
  decisions: [],
  receipts: [],
  check: { amountEur: 10000, on: '2026-09-01' },
  calculator: null,
  ...over,
});
const decision = (amount: string, over = {}) => ({
  id: 'd1',
  refundAmountEur: amount,
  awardBasis: null,
  priorAwardEur: null,
  on: '2026-11-01',
  ...over,
});
const receipt = (over: Partial<ReceiptFacts> = {}): ReceiptFacts => ({
  id: 'r1',
  amountCents: 2_000_000,
  feeCents: 195000,
  firmCents: 17850,
  atlaesCents: 177150,
  surchargeCents: 0,
  on: '2026-12-01',
  invoiced: true,
  ...over,
});
const value = (over: Partial<OrderFacts> = {}) =>
  pipelineOrder(order(over), terms);

describe('where the estimate comes from', () => {
  const staff = { amountEur: '9000.00', on: '2026-12-02', reason: 'Payslips' };
  const calculator = { amountEur: '7000.00', on: '2026-01-01' };

  it('takes the first that is there, and dates it', () => {
    const all = { staff, calculator, decisions: [decision('8000.00')] };
    expect(estimateOf(order(all))).toEqual({
      basis: 'staff',
      totalCents: 900000,
      on: '2026-12-02',
    });
    expect(estimateOf(order({ ...all, staff: null }))).toEqual({
      basis: 'decision',
      totalCents: 800000,
      on: '2026-11-01',
    });
    expect(estimateOf(order({ receipts: [receipt()] }))?.basis).toBe(
      'received'
    );
    expect(estimateOf(order({ calculator }))?.basis).toBe('check');
    expect(estimateOf(order({ calculator, check: null }))?.basis).toBe(
      'calculator'
    );
    expect(estimateOf(order({ check: null }))).toBeNull();
  });

  it('reads a further decision as staff recorded it', () => {
    const further = (over: object) =>
      estimateOf(
        order({
          decisions: [decision('3000.00', over), decision('8000.00')],
        })
      );
    expect(
      further({ awardBasis: 'additional', priorAwardEur: '8000.00' })
        ?.totalCents
    ).toBe(1_100_000);
    // Nobody said yet what the second amount is: no guess.
    expect(further({})).toBeNull();
  });

  it('is never less than what arrived', () => {
    const o = order({
      staff: { ...staff, amountEur: '100.00' },
      receipts: [receipt()],
    });
    expect(estimateOf(o)?.totalCents).toBe(2_000_000);
  });
});

describe('expected revenue without VAT', () => {
  it('follows the fee rules of the payout', () => {
    // 975.00 less the firm's 178.50 = 796.50 with VAT.
    expect(value()).toMatchObject({
      remainingRefundCents: 1_000_000,
      remainingRevenueCents: 66933,
    });
    expect(value({ deregistration: true })?.remainingRevenueCents).toBe(71134);
    expect(value({ direct: true })?.remainingRevenueCents).toBe(81933);
    // A small refund: the firm is paid once a year, not out of this one.
    expect(
      value({ check: { amountEur: 1000, on: TODAY } })?.remainingRevenueCents
    ).toBe(8193);
  });

  it('leaves out what is invoiced and uses the rest of the cap', () => {
    const o = value({
      decisions: [decision('30000.00')],
      receipts: [receipt()],
    });
    // Cap 2,500.00 less 1,950.00 taken, no second firm fee: 550.00.
    expect(o).toMatchObject({
      invoicedCents: 2_000_000,
      remainingRefundCents: 1_000_000,
      remainingRevenueCents: 46218,
    });
  });

  it('counts money that arrived and is not invoiced with its own fees', () => {
    expect(value({ receipts: [receipt({ invoiced: false })] })).toMatchObject({
      receivedCents: 2_000_000,
      remainingRefundCents: 2_000_000,
      remainingRevenueCents: 148866,
    });
  });

  it('expects nothing more from a credit without a fee', () => {
    const second = receipt({
      id: 'r2',
      amountCents: 400_000,
      feeCents: 0,
      firmCents: 0,
      atlaesCents: 0,
      invoiced: false,
    });
    expect(value({ receipts: [receipt(), second] })).toBeNull();
    expect(
      value({
        decisions: [decision('25000.00')],
        receipts: [receipt(), second],
      })
    ).toMatchObject({
      invoicedCents: 2_000_000,
      remainingRefundCents: 100_000,
    });
  });

  it('is no order of the pipeline once everything is invoiced', () => {
    expect(value({ receipts: [receipt()] })).toBeNull();
  });
});

describe('the figures', () => {
  it('keep future orders apart and never count a missing estimate as zero', () => {
    const orders = [
      value(),
      value({ claimId: 'c2', group: 'future', fileFrom: '2027-06-01' }),
      value({ claimId: 'c3' }),
      value({ claimId: 'c4', check: null }),
    ].map((o) => o!);
    expect(orders.map((o) => o.group)).toEqual([
      'active',
      'future',
      'active',
      'active',
    ]);
    expect(orders[3]).toMatchObject({
      estimate: null,
      remainingRefundCents: null,
      remainingRevenueCents: null,
    });
    expect(pipelineFigures(orders)).toEqual({
      active: {
        orders: 3,
        withEstimate: 2,
        withoutEstimate: 1,
        refundCents: 2_000_000,
        revenueCents: 133866,
      },
      future: {
        orders: 1,
        withEstimate: 1,
        withoutEstimate: 0,
        refundCents: 1_000_000,
        revenueCents: 66933,
      },
      combined: {
        orders: 4,
        withEstimate: 3,
        withoutEstimate: 1,
        refundCents: 3_000_000,
        revenueCents: 200799,
      },
      bases: [{ basis: 'check', orders: 3, refundCents: 3_000_000 }],
    });
  });
});
