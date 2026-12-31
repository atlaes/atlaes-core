/** The admin's panel for a returned payment, and the server's rules. */
import { describe, expect, it } from 'vitest';
import {
  checkInput,
  needsCover,
  retryText,
  returnStep,
  type CheckForm,
} from '../../../../apps/admin/lib/returned-payment-rules';
import type {
  PaymentReturn,
  ReturnedPaymentView,
} from '../../../../apps/admin/lib/returned-payments-api';
import {
  authoriseProblem,
  authorisedCents,
  checkProblem,
  retryAmountCents,
  shortfallCents,
  type ReturnFacts,
} from '../services/payout-flow/return-rules';

const ret = (over: Partial<PaymentReturn> = {}) =>
  ({
    id: 'r1',
    leg: 'line',
    location: 'law_firm',
    checkedAt: '2026-12-01T10:00:00Z',
    sentEur: 10_000,
    chargesEur: 50,
    atlaesError: false,
    ...over,
  }) as PaymentReturn;
const view = (
  over: Partial<ReturnedPaymentView> = {}
): ReturnedPaymentView => ({
  open: null,
  history: [],
  instructionVersion: 1,
  returnable: [],
  proposedEur: null,
  signedEur: 10_000,
  blocked: { authorise: null, notSent: null, mistake: null, sentAgain: null },
  ...over,
});
const form: CheckForm = {
  location: 'law_firm',
  amount: '9950',
  currency: 'INR',
  returnedOn: '',
  evidence: 'Statement line 4',
  atlaesError: false,
};

describe('the panel', () => {
  it('offers one step at a time', () => {
    expect(returnStep(view())).toBe('none');
    expect(
      returnStep(view({ returnable: [{ lineId: 'l', label: 'x' }] }))
    ).toBe('record');
    expect(returnStep(view({ open: ret({ checkedAt: null }) }))).toBe('check');
    expect(returnStep(view({ open: ret({ location: 'unknown' }) }))).toBe(
      'check'
    );
    expect(returnStep(view({ open: ret() }))).toBe('decide');
  });

  it('says what is sent and who bears the charges', () => {
    expect(retryText(view({ open: ret(), proposedEur: 9950 }))).toMatch(
      /€9,950\.00 goes back .*signed for €10,000\.00 before.*€10,000\.00 was sent and €9,950\.00 came back.*€50\.00 is not paid again/
    );
    const error = ret({ atlaesError: true });
    expect(needsCover(error)).toBe(true);
    expect(needsCover(ret())).toBe(false);
    expect(retryText(view({ open: error, proposedEur: 10_000 }))).toMatch(
      /€10,000\.00 .*ATLAES covers the missing €50\.00/
    );
    expect(
      retryText(view({ open: ret({ location: 'summitfx' }), proposedEur: 1 }))
    ).toMatch(/no exchange loss/);
  });

  it('sends the check only when it is complete', () => {
    expect(checkInput(form)).toMatchObject({
      returnedAmount: 9950,
      returnedCurrency: 'EUR',
      returnedOn: null,
    });
    expect(checkInput({ ...form, amount: '' })).toBeNull();
    expect(checkInput({ ...form, evidence: ' ' })).toBeNull();
    expect(checkInput({ ...form, location: 'unknown' })).toMatchObject({
      returnedAmount: null,
    });
    expect(
      checkInput({ ...form, location: 'summitfx', currency: 'in' })
    ).toBeNull();
  });
});

describe('the server', () => {
  const row = {
    leg: 'line' as const,
    sentEur: '10000.00',
    location: 'law_firm' as const,
    returnedAmount: '9950.00',
    atlaesError: false,
    checkedAt: new Date(),
  };
  const facts: ReturnFacts = {
    signed: true,
    assignmentStopped: false,
    otherHold: false,
    claimHeld: false,
    reviewOpen: false,
    risk: null,
    linesKept: true,
    linesOpen: true,
    linesPaid: false,
    changedInstruction: false,
    signedCents: 1_000_000,
    dueCents: 995_000,
  };
  it('works out the new transfer to the cent', () => {
    expect(retryAmountCents(row)).toBe(995_000);
    expect(retryAmountCents({ ...row, atlaesError: true })).toBe(1_000_000);
    expect(retryAmountCents({ ...row, returnedAmount: '9949.99' })).toBe(
      994_999
    );
  });
  it('refuses while anything else is open', () => {
    expect(authoriseProblem(row, facts, null)).toBeNull();
    for (const [over, text] of [
      [{ assignmentStopped: true }, /paid twice by the sender/],
      [{ otherHold: true }, /bank change/],
      [{ signed: false }, /not signed/],
      [{ claimHeld: true }, /payout hold/],
      [{ reviewOpen: true }, /review/],
      [{ risk: 'Report open' }, /Report open/],
      [{ linesOpen: false }, /sent again/],
    ] as const)
      expect(authoriseProblem(row, { ...facts, ...over }, null)).toMatch(text);
    expect(authoriseProblem({ ...row, checkedAt: null }, facts, null)).toMatch(
      /Record first/
    );
    expect(
      authoriseProblem({ ...row, atlaesError: true }, facts, null)
    ).toMatch(/covers the difference/);
  });
  it('authorises only the amount of the new instruction', () => {
    const changed = { ...facts, linesKept: false, changedInstruction: true };
    expect(authorisedCents(row, changed)).toBe(995_000);
    expect(authoriseProblem(row, changed, null)).toMatch(
      /signed for EUR 10000\.00, but EUR 9950\.00/
    );
    expect(
      authoriseProblem(row, { ...changed, signedCents: 995_000 }, null)
    ).toBeNull();
  });
  it('takes off only what a checked return is short of', () => {
    const r = { ...row, closedAt: null, outcome: null };
    expect(shortfallCents(r)).toBe(5_000);
    expect(shortfallCents({ ...r, checkedAt: null })).toBe(0);
    expect(shortfallCents({ ...r, atlaesError: true })).toBe(0);
    expect(shortfallCents({ ...r, location: 'unknown' })).toBe(0);
    const closedAt = new Date();
    expect(shortfallCents({ ...r, closedAt, outcome: 'retry' })).toBe(5_000);
    expect(shortfallCents({ ...r, closedAt, outcome: 'sent_again' })).toBe(0);
  });
  it('takes only a possible check', () => {
    const c = {
      location: 'law_firm' as const,
      returnedAmount: 9950,
      returnedOn: null,
      evidence: 'Statement',
      atlaesError: false,
    };
    const today = '2026-12-10';
    expect(checkProblem(row, c, today)).toBeNull();
    expect(checkProblem(row, { ...c, location: 'summitfx' }, today)).toMatch(
      /SummitFX has not paid/
    );
    expect(
      checkProblem(row, { ...c, returnedOn: '2026-12-11' }, today)
    ).toMatch(/future/);
    expect(checkProblem(row, { ...c, returnedCurrency: 'USD' }, today)).toMatch(
      /EUR/
    );
  });
});
