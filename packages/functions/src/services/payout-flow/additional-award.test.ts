import { describe, expect, it } from 'vitest';
import { computeFeeSplit } from '../drv-pack/fee';
import { buildZahlungserklaerungText } from '../gpr-payout/zahlungserklaerung';
import { buildPayoutLines } from '../payout-queue/lines';
import { payoutEmail } from '../payout-emails/templates';
import {
  awardFigures,
  awardState,
  priorFeesOf,
  suggestedPriorAward,
} from './additional-award';
import { autoMatchTarget, readinessGap } from './readiness';
import { buildRefundBreakdown, figureProblems } from './refund-breakdown';
import { refundCase, refundItems, refundTask } from './refund-documents';

const at = (day: string) => new Date(`${day}T10:00:00Z`);
const signed = {
  id: 'r1',
  status: 'signed',
  decisionId: 'd1' as string | null,
  matchedAt: at('2026-11-20'),
  signedAt: at('2026-11-25'),
  amountReceivedEur: '4250.00',
  feeEur: '464.38',
  lawFirmFeeEur: '178.50',
  deregistrationSurchargeEur: '50.00',
};
const open = {
  ...signed,
  id: 'r2',
  status: 'open',
  decisionId: null,
  matchedAt: null,
  signedAt: null,
  amountReceivedEur: '420.00',
};
const decision = (over: object = {}) => ({
  id: 'd2',
  refundAmountEur: '4670.00',
  publishedAt: at('2026-12-10'),
  createdAt: at('2026-12-10'),
  awardBasis: null as string | null,
  priorAwardEur: null as string | null,
  ...over,
});
const revised = decision({ awardBasis: 'cumulative', priorAwardEur: '4250' });

describe('fees of an additional refund', () => {
  it('counts signed payouts only', () => {
    expect(priorFeesOf([open, { ...signed, status: 'cancelled' }])).toBeNull();
    expect(priorFeesOf([signed, open])).toEqual({
      percentageFee: 414.38,
      lawFirmFee: 178.5,
      deregistration: 50,
    });
  });

  it('never repeats the retention or the deregistration service', () => {
    const s = computeFeeSplit(420, undefined, {
      deregistrationSurchargeEur: 50,
      prior: priorFeesOf([signed]),
    });
    expect(s).toMatchObject({
      fee: 40.95,
      lawFirmFee: 0,
      atlaesShare: 40.95,
      deregistrationSurcharge: 0,
      clientAmount: 379.05,
      smallRefund: false,
      capped: false,
    });
  });

  it('charges only what is left of the cap, then nothing', () => {
    const prior = { percentageFee: 2340, lawFirmFee: 178.5, deregistration: 0 };
    expect(computeFeeSplit(3000, undefined, { prior })).toMatchObject({
      fee: 160,
      capped: true,
      clientAmount: 2840,
    });
    expect(
      computeFeeSplit(3000, undefined, {
        prior: { ...prior, percentageFee: 2500 },
      })
    ).toMatchObject({ fee: 0, atlaesShare: 0, clientAmount: 3000 });
  });

  // Handover v1.2 ch. 07: the first payout decides for the whole mandate.
  it('never keeps the law-firm fee after a small first payout', () => {
    const first = computeFeeSplit(1000);
    expect(first).toMatchObject({
      fee: 97.5,
      lawFirmFee: 0,
      atlaesShare: 97.5,
      clientAmount: 902.5,
      smallRefund: true,
    });
    const prior = { percentageFee: 97.5, lawFirmFee: 0, deregistration: 0 };
    // The client's amount is the one before this rule was corrected.
    expect(computeFeeSplit(4000, undefined, { prior })).toMatchObject({
      fee: 390,
      lawFirmFee: 0,
      atlaesShare: 390,
      clientAmount: 3610,
      smallRefund: false,
    });
    // Nor does a second small payout count again.
    expect(computeFeeSplit(500, undefined, { prior })).toMatchObject({
      lawFirmFee: 0,
      clientAmount: 451.25,
      smallRefund: false,
    });
  });

  it('works out the further-award examples of the handover', () => {
    const first = computeFeeSplit(10000);
    expect(first).toMatchObject({ fee: 975, lawFirmFee: 178.5 });
    const prior = { percentageFee: 975, lawFirmFee: 178.5, deregistration: 0 };
    expect(computeFeeSplit(2000, undefined, { prior })).toMatchObject({
      fee: 195,
      lawFirmFee: 0,
      atlaesShare: 195,
      clientAmount: 1805,
      smallRefund: false,
    });
    const used = { ...prior, percentageFee: 2500 };
    expect(computeFeeSplit(2000, undefined, { prior: used })).toMatchObject({
      fee: 0,
      lawFirmFee: 0,
      atlaesShare: 0,
      clientAmount: 2000,
      smallRefund: false,
    });
    // €15,000 awarded, €12,000 received first and €3,000 later.
    expect(computeFeeSplit(12000).fee).toBe(1170);
    expect(
      computeFeeSplit(3000, undefined, {
        prior: { ...prior, percentageFee: 1170 },
      })
    ).toMatchObject({ fee: 292.5, lawFirmFee: 0, clientAmount: 2707.5 });
    // Documented interest is part of the amount received.
    expect(computeFeeSplit(15350).fee).toBe(1496.63);
  });

  it('the first payout is small up to a fee of €178.50 exactly', () => {
    expect(computeFeeSplit(1830.77)).toMatchObject({
      percentageFee: 178.5,
      smallRefund: true,
      lawFirmFee: 0,
      atlaesShare: 178.5,
    });
    expect(computeFeeSplit(1830.87)).toMatchObject({
      percentageFee: 178.51,
      smallRefund: false,
      lawFirmFee: 178.5,
      atlaesShare: 0.01,
    });
  });
});

describe('what a further decision pays out', () => {
  it('works out the difference for both ways of stating it', () => {
    const figures = { priorEur: 4250, totalEur: 4670, additionalEur: 420 };
    expect(awardFigures(revised)).toEqual(figures);
    expect(
      awardFigures(
        decision({
          refundAmountEur: '420',
          awardBasis: 'additional',
          priorAwardEur: '4250',
        })
      )
    ).toEqual(figures);
  });

  it('stays unclear without a basis or with an impossible total', () => {
    expect(awardFigures(decision())).toBeNull();
    expect(
      awardFigures(
        decision({ awardBasis: 'cumulative', priorAwardEur: '4670' })
      )
    ).toBeNull();
    expect(awardState(decision(), [signed, open]).kind).toBe('unclear');
    // Even if the stated amount happens to equal the credit.
    const equal = decision({ refundAmountEur: '420.00' });
    expect(autoMatchTarget(equal, [signed, open])).toBeNull();
    expect(readinessGap(equal, open, [signed, open])).toBe('award_unclear');
  });

  it('matches the difference, not the revised total', () => {
    expect(autoMatchTarget(revised, [signed, open])?.id).toBe('r2');
    const full = { ...open, amountReceivedEur: '4670.00' };
    expect(autoMatchTarget(revised, [signed, full])).toBeNull();
    expect(readinessGap(revised, full, [signed, full])).toBe('amount_mismatch');
  });

  it('does not pay out a decision twice', () => {
    const d1 = decision({ id: 'd1', refundAmountEur: '4250.00' });
    const again = { ...open, amountReceivedEur: '4250.00' };
    expect(autoMatchTarget(d1, [signed, again])).toBeNull();
    expect(readinessGap(d1, again, [signed, again])).toBe('decision_paid');
    // Paid out before decisions were linked to releases.
    const old = { ...signed, decisionId: null };
    const before = decision({ createdAt: at('2026-11-01') });
    expect(awardState(before, [old]).kind).toBe('paid');
    expect(awardState(decision(), [old]).kind).toBe('unclear');
  });

  it('suggests the total of the decision paid last', () => {
    const d1 = decision({ id: 'd1', refundAmountEur: '4250.00' });
    expect(suggestedPriorAward([decision(), d1], [signed, open])).toBe(4250);
    expect(
      suggestedPriorAward([], [{ ...signed, amountReceivedEur: '4200.00' }])
    ).toBe(4200);
    expect(
      suggestedPriorAward(
        [revised],
        [signed, { ...signed, decisionId: 'd2', signedAt: at('2026-12-12') }]
      )
    ).toBe(4670);
  });
});

describe('outstanding documents', () => {
  const items = (d: ReturnType<typeof decision>, releases: object[]) =>
    refundItems(
      refundCase({
        claimId: 'c',
        today: '2026-12-14',
        closures: new Set(),
        days: {
          missingDecision: { alertDay: 8, escalateDay: 12 },
          missingPayment: { alertDay: 8, escalateDay: 12 },
        },
        decision: {
          ...d,
          receivedAt: '2026-12-10',
          atlaesReceivedAt: '2026-12-10',
        } as never,
        releases: releases.map((r) => ({
          valueDate: '2026-12-11',
          ...r,
        })) as never,
        status: 'submitted',
        fundsReceivedAt: null,
        decisionReceivedAt: null,
      })
    );

  it('waits for the difference, not for the whole award', () => {
    expect(items(revised, [signed])).toMatchObject([
      { kind: 'payment', amountEur: 420 },
    ]);
  });

  it('asks staff what the amount stands for', () => {
    const [item] = items(decision(), [signed, open]);
    expect(item).toMatchObject({ kind: 'reconcile', awardUnclear: true });
    expect(
      refundTask(item, 'REF', {
        missingDecision: { alertDay: 8, escalateDay: 12 },
        missingPayment: { alertDay: 8, escalateDay: 12 },
      })?.detail
    ).toContain('additional amount or the revised total');
  });
});

describe('what the client sees and signs', () => {
  const prior = {
    percentageFee: 414.38,
    lawFirmFee: 178.5,
    deregistration: 50,
  };
  const figures = (amount: number, p = prior) => {
    const s = computeFeeSplit(amount, undefined, { prior: p });
    return {
      amountReceived: s.amountReceived,
      fee: s.fee,
      deregistration: s.deregistrationSurcharge,
      lawFirmFee: s.lawFirmFee,
      atlaesShare: s.atlaesShare,
      clientAmount: s.clientAmount,
      capped: s.capped,
      smallRefund: s.smallRefund,
      additional: true,
      prior: p,
    };
  };

  it('labels the breakdown and shows no split without a retention', () => {
    const b = buildRefundBreakdown(figures(420));
    expect(b.rows.map((r) => [r.label, r.amount])).toEqual([
      ['Additional refund amount', '€420.00'],
      ['Service fee (9.75%, including VAT)', '− €40.95'],
      ['Amount available for payout', '€379.05'],
    ]);
    expect(b.allocation).toBeNull();
    const used = buildRefundBreakdown(
      figures(420, { ...prior, percentageFee: 2500 })
    );
    expect(used.rows[1]).toMatchObject({
      label: 'Service fee (maximum already paid)',
      amount: '€0.00',
    });
  });

  it('holds figures that ignore the earlier fees', () => {
    expect(figureProblems(figures(420))).toEqual([]);
    expect(figureProblems({ ...figures(420), prior: null })[0]).toMatch(
      /fees already paid/
    );
    expect(
      figureProblems({
        ...figures(4000),
        lawFirmFee: 178.5,
        atlaesShare: 211.5,
        prior: { ...prior, lawFirmFee: 0 },
      })
    ).toEqual([
      expect.stringMatching(
        /€178\.50 is kept back a second time.*a manager has to assign it to this case again, with a reason/
      ),
    ]);
    // Recorded as small before the rule was corrected: no amount changes.
    expect(
      figureProblems({
        ...figures(420, { ...prior, lawFirmFee: 0 }),
        smallRefund: true,
      })
    ).toEqual([]);
  });

  const ze = (amount: number, priorFees: typeof prior | null) => {
    const t = buildZahlungserklaerungText({
      firstName: 'Mei',
      lastName: 'Tanaka',
      aktenzeichen: '06303-26',
      amountReceivedEur: amount,
      invoiceNumber: 'TEST-1',
      atlaesIban: 'DE00 TEST',
      route: 'A',
      account: {
        accountHolder: 'Mei Tanaka',
        bank: 'Example Bank',
        country: 'DE',
        accountNumber: 'DE00 TEST',
        currency: 'EUR',
      },
      signature: null,
      priorFees,
    });
    return {
      de: t.german.flatMap((s) => s.lines),
      en: t.english.flatMap((s) => s.lines),
    };
  };

  it('names the additional amount in both languages', () => {
    const { de, en } = ze(420, prior);
    expect(de).toContain('Zusätzlicher Erstattungsbetrag · 420,00 EUR');
    expect(en).toContain('Additional refund amount · €420.00');
    expect(de.filter((l) => /^\d\. /.test(l))).toEqual([
      '1. Überweisung an ATLAES GmbH · 40,95 EUR',
      '2. Auszahlung des Restbetrags · 379,05 EUR',
    ]);
    expect(en.join(' ')).not.toContain('retain');
  });

  it('leaves out ATLAES once the cap is used up', () => {
    const { de, en } = ze(420, { ...prior, percentageFee: 2500 });
    expect(de.filter((l) => /^\d\. /.test(l))).toEqual([
      '1. Auszahlung des Restbetrags · 420,00 EUR',
    ]);
    expect(en.join(' ')).not.toContain('ATLAES');
  });

  it('leaves the first instruction as it was', () => {
    const { de } = ze(4250, null);
    expect(de.join(' ')).toContain('Erstattungsbetrag von 4.250,00 EUR');
    expect(de.filter((l) => /^\d\. /.test(l))).toHaveLength(3);
  });

  it('marks the transfers and drops an empty one', () => {
    const f = figures(420, { ...prior, percentageFee: 2500 });
    const lines = buildPayoutLines({
      clientName: 'Mei Tanaka',
      figures: {
        ...f,
        feeCapped: f.capped,
        invoiceNumber: null,
        route: 'A',
        account: null,
      },
      atlaes: { holder: 'ATLAES GmbH', iban: null, bic: null, bank: null },
      feeCapEur: 2500,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'client', amount: 420 });
    expect(lines[0].remarks).toMatch(/^Additional refund/);
  });

  it('writes about an additional refund, else the approved text', () => {
    const v = {
      product: 'gpr' as const,
      firstName: 'Mei',
      links: { review: 'r', payout: 'p', decisionUpload: 'd', receipt: 'x' },
    };
    expect(payoutEmail('E1R', { ...v, additional: true }).subject).toBe(
      'Your additional refund is ready to review'
    );
    expect(payoutEmail('E1R', v)).toMatchObject({
      subject: 'Your refund statement is ready to review',
      preheader: 'Good news! Your German pension refund has been granted.',
    });
  });
});
