import { describe, expect, it } from 'vitest';
import {
  addedText,
  canDecide,
  caseState,
  filterEntries,
  paymentChoice,
  type OldProcessCase,
  type OldProcessEntry,
} from '../../../../apps/admin/lib/old-process-rules';

const payout = {
  releaseId: 'r',
  amountEur: 10,
  valueDate: '2026-12-01',
  stopped: true,
  sent: false,
};
const c = (over: Partial<OldProcessCase> = {}): OldProcessCase => ({
  claimId: 'c',
  name: 'Mei Example',
  by: 'vsnr',
  waiting: true,
  decision: null,
  payouts: [],
  credits: [],
  ...over,
});
const decided = (decision: 'same' | 'separate' | 'twice') => ({
  decision,
  reason: 'Checked',
  by: null,
  at: '2026-12-01T10:00:00Z',
});

describe('old process list', () => {
  it('says where each case stands', () => {
    expect(caseState(c())).toMatch(/No payment is booked/);
    expect(caseState(c({ payouts: [payout] }))).toMatch(/payout is stopped/);
    expect(caseState(c({ payouts: [{ ...payout, sent: true }] }))).toMatch(
      /paid twice/
    );
    expect(
      caseState(c({ waiting: false, decision: decided('separate') }))
    ).toMatch(/Another payment/);
    expect(caseState(c({ decision: decided('same') }))).toMatch(
      /handled outside/
    );
    expect(caseState(c({ waiting: false, decision: decided('same') }))).toMatch(
      /taken back/
    );
    const twice = { waiting: false, decision: decided('twice') };
    expect(caseState(c(twice))).toMatch(/goes back to the sender/);
    expect(
      caseState(c({ ...twice, payouts: [{ ...payout, sent: true }] }))
    ).toMatch(/was sent here/);
  });

  it('needs the payment it is about', () => {
    expect(canDecide(c(), '')).toEqual({
      same: true,
      separate: true,
      twice: false,
    });
    expect(canDecide(c({ payouts: [payout] }), '')).toMatchObject({
      same: false,
      twice: false,
    });
    expect(canDecide(c({ payouts: [payout] }), 'r:r')).toMatchObject({
      same: true,
      twice: true,
    });
    expect(canDecide(c({ payouts: [payout] }), 'l:x')).toMatchObject({
      same: false,
      twice: true,
    });
    expect(paymentChoice('l:x')).toEqual({ releaseId: null, lineId: 'x' });
  });

  it('filters', () => {
    const e = (id: string, cases: OldProcessCase[]) =>
      ({ id, cases }) as unknown as OldProcessEntry;
    const all = [
      e('open', [c({ decision: decided('separate') }), c()]),
      e('done', [c({ decision: decided('same') })]),
      e('none', []),
    ];
    const ids = (f: 'open' | 'all' | 'no_case') =>
      filterEntries(all, f).map((x) => x.id);
    expect(ids('open')).toEqual(['open']);
    expect(ids('no_case')).toEqual(['none']);
    expect(ids('all')).toHaveLength(3);
  });

  it('says what an import did', () => {
    expect(addedText({ added: 1, known: 0, stopped: 0, blanked: 0 })).toBe(
      '1 entry added.'
    );
    expect(addedText({ added: 3, known: 2, stopped: 1, blanked: 2 })).toBe(
      '3 entries added. 2 entries already on the list. Something that looks like a bank account number was removed from the text of 2 rows. 1 payout stopped until a manager decides.'
    );
  });
});
