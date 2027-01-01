import { describe, expect, it } from 'vitest';
import type { OldProcessRefund } from '../old-process/blocks';
import { carriedAwards, missingAwards } from './missing-awards';

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));
const on = (day: number) => `2026-12-${String(day).padStart(2, '0')}`;
const decision = (id: string, day: number, eur: string | null, over = {}) => ({
  id,
  decisionDate: on(day) as string | null,
  createdAt: at(day),
  refundAmountEur: eur,
  awardBasis: null as string | null,
  priorAwardEur: null as string | null,
  awardApprovedBy: null as string | null,
  ...over,
});
const further = (basis: string, prior: string) => ({
  awardBasis: basis,
  priorAwardEur: prior,
  awardApprovedBy: 'manager',
});
const credit = (
  id: string,
  decisionId: string | null,
  eur: string,
  day = 20
) => ({
  id,
  decisionId,
  amountReceivedEur: eur,
  signedAt: at(day),
  matchedAt: at(day),
});
const old = (day: number, over: Partial<OldProcessRefund> = {}) =>
  ({
    decision: 'same',
    releaseId: null,
    amount: null,
    decidedAt: at(day),
    ...over,
  }) as OldProcessRefund;
const missing = (...args: Parameters<typeof missingAwards>) =>
  missingAwards(...args).map((m) => [m.decisionId, m.missingEur]);

const a = decision('a', 1, '5000.00');

describe('money of refund decisions that is missing', () => {
  it('counts every decision for itself, to the cent', () => {
    expect(missing([a], [])).toEqual([['a', 5000]]);
    expect(missing([a], [credit('r', 'a', '5000.00')])).toEqual([]);
    expect(missing([a], [credit('r', 'a', '4999.99')])).toEqual([['a', 0.01]]);
    const b = decision('b', 5, '900.00', further('additional', '5000.00'));
    expect(missing([b, a], [credit('r', 'a', '5000.00')])).toEqual([
      ['b', 900],
    ]);
    expect(missing([a, decision('b', 5, '0.00')], [])).toEqual([['a', 5000]]);
    expect(missing([decision('b', 5, '0.00')], [])).toEqual([]);
    expect(missing([decision('b', 5, null)], [])).toEqual([['b', null]]);
  });

  it('reads a revised total as what is new, and as what it replaces', () => {
    const b = decision('b', 5, '5900.00', further('cumulative', '5000.00'));
    const paid = [credit('r', 'a', '5000.00'), credit('s', 'b', '900.00')];
    expect(missing([a, b], paid)).toEqual([]);
    expect(missing([a, b], paid.slice(0, 1))).toEqual([['b', 900]]);
    // c replaces b: 5,000 were awarded before, not 5,900.
    const c = decision('c', 9, '6200.00', further('cumulative', '5000.00'));
    const all = [credit('r', 'a', '5000.00'), credit('s', 'c', '1200.00')];
    expect(missing([a, b, c], all)).toEqual([]);
    // Only a manager can say so.
    expect(missing([a, b, { ...c, awardApprovedBy: null }], all)).toEqual([
      ['b', 900],
    ]);
  });

  it('tells an award paid with another one from money that is missing', () => {
    const b = decision('b', 5, '900.00', further('additional', '5000.00'));
    const carried = (...args: Parameters<typeof carriedAwards>) => {
      const c = carriedAwards(...args);
      expect(!c || !missing(...args).length).toBe(true);
      return c && [c.awards.map((x) => x.decisionId), c.surplus];
    };
    const with900 = [['b'], [{ releaseId: 'r', eur: 900 }]];
    expect(carried([a, b], [credit('r', 'a', '5900.00')])).toEqual(with900);
    // Signed before both were recorded.
    expect(carried([a, b], [credit('r', null, '5900.00', 0)])).toEqual(with900);
    expect(carried([a, b], [], [old(7, { amount: '5900.00' })])).toEqual([
      ['b'],
      [{ releaseId: null, eur: 900 }],
    ]);
    // Paid under a, which another decision replaced.
    expect(
      carried(
        [{ ...a, refundAmountEur: '0.00' }, decision('b', 5, '4500.00')],
        [credit('r', 'a', '5000.00')]
      )
    ).toEqual([['b'], [{ releaseId: 'r', eur: 5000 }]]);
    // One cent too little in all.
    const short = [credit('r', 'a', '5899.99')];
    expect(carried([a, b], short)).toBeNull();
    expect(missing([a, b], short)).toEqual([['b', 900]]);
    // Each has its own; an amount nobody knows is never covered.
    expect(
      carried([a, b], [credit('r', 'a', '5000.00'), credit('s', 'b', '900.00')])
    ).toBeNull();
    expect(
      carried([a, decision('b', 5, null)], [credit('r', 'a', '9000.00')])
    ).toBeNull();
    // The same refund on both lists is no second one.
    const c = decision('c', 9, '700.00');
    expect(
      carried(
        [a, c],
        [credit('r', 'a', '5000.00')],
        [old(7, { amount: '5000.00' })]
      )
    ).toBeNull();
  });

  it('never guesses that two equal decisions are one letter', () => {
    const twin = { ...a, id: 'twin', createdAt: at(3) };
    for (const [id, other] of [
      ['a', 'twin'],
      ['twin', 'a'],
    ]) {
      const paid = [credit('r', id, '5000.00')];
      expect(missing([a, twin], paid)).toEqual([[other, 5000]]);
      // A manager said that the unpaid one is not an award of its own.
      const said = [a, twin].map((d) =>
        d.id === other ? { ...d, refundAmountEur: '0.00' } : d
      );
      expect(missing(said, paid)).toEqual([]);
    }
  });

  it('takes a rest as settled once a person noted that nothing will come', () => {
    const part = [credit('r', 'a', '2000.00')];
    expect(missing([a], part)).toEqual([['a', 3000]]);
    const closed = new Map([['r', 300000]]);
    expect(missing([a], part, [], closed)).toEqual([]);
    // Only that much: lowered later it still holds, raised it does not.
    const now = (refundAmountEur: string) => ({ ...a, refundAmountEur });
    expect(missing([now('4000.00')], part, [], closed)).toEqual([]);
    expect(missing([now('5000.01')], part, [], closed)).toEqual([['a', 0.01]]);
  });

  it('counts an old payout without a decision for the one of its time', () => {
    const r = credit('r', null, '5000.00', 2);
    expect(missing([a], [r])).toEqual([]);
    expect(missing([a, decision('b', 5, '900.00')], [r])).toEqual([['b', 900]]);
    // Recorded after the payout: the amount decides.
    expect(missing([decision('a', 5, '5000.00')], [r])).toEqual([]);
    expect(missing([decision('a', 5, '5500.00')], [r])).toEqual([['a', 500]]);
  });

  it('uses a refund of the old process once', () => {
    const b = decision('b', 5, '900.00', further('additional', '5000.00'));
    expect(missing([a], [], [old(2)])).toEqual([]);
    expect(missing([a, b], [], [old(2)])).toEqual([['b', 900]]);
    expect(missing([a, b], [], [old(7)])).toEqual([['b', 900]]);
    expect(missing([a, b], [], [old(2), old(7)])).toEqual([]);
    // About the first award, which a payout covers; not about the later one.
    const paid = [credit('r', 'a', '5000.00')];
    expect(missing([a, b], paid, [old(2)])).toEqual([['b', 900]]);
    expect(missing([a, b], paid, [old(7)])).toEqual([]);
    // Said before any decision was recorded.
    expect(missing([b], [], [old(1)])).toEqual([]);
    // By amount, where the list has one.
    expect(missing([a, b], [], [old(7, { amount: '900.00' })])).toEqual([
      ['a', 5000],
    ]);
    expect(missing([a, b], [], [old(7, { amount: '5900.00' })])).toEqual([]);
    expect(missing([a], [], [old(2, { amount: '2000.00' })])).toEqual([
      ['a', 3000],
    ]);
  });

  it('never counts the second credit of a refund paid twice', () => {
    const b = decision('b', 5, '900.00', further('additional', '5000.00'));
    const second = credit('r', 'a', '5000.00');
    expect(
      missing([a, b], [second], [old(7, { decision: 'twice', releaseId: 'r' })])
    ).toEqual([['b', 900]]);
  });
});
