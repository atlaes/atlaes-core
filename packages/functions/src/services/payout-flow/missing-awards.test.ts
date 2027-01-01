import { describe, expect, it } from 'vitest';
import type { OldProcessRefund } from '../old-process/blocks';
import { missingAwards } from './missing-awards';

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

  it('never covers another decision with what is above an award', () => {
    const b = decision('b', 5, '900.00', further('additional', '5000.00'));
    expect(missing([a, b], [credit('r', 'b', '5900.00')])).toEqual([
      ['a', 5000],
    ]);
    const low = { ...a, refundAmountEur: '4100.00' };
    expect(missing([low, b], [credit('r', 'a', '5000.00')])).toEqual([
      ['b', 900],
    ]);
    // Signed before both were recorded: one of them.
    expect(missing([a, b], [credit('r', null, '5900.00', 0)])).toEqual([
      ['b', 900],
    ]);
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
    expect(missing([a], part, [], new Set(['r']))).toEqual([]);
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
    expect(missing([a, b], [], [old(7, { amount: '5900.00' })])).toEqual([
      ['b', 900],
    ]);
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
