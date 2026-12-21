import { describe, expect, it } from 'vitest';
import { DEFAULT_REFUND_DOCUMENTS } from '../ops-settings';
import {
  caseReference,
  refundCase,
  refundItems,
  refundTask,
  type RefundCase,
} from './refund-documents';

const release = (
  o: Partial<RefundCase['releases'][number]> = {}
): RefundCase['releases'][number] => ({
  id: 'r1',
  status: 'open',
  valueDate: '2026-11-02',
  amountReceivedEur: '4250.00',
  decisionId: null,
  matched: false,
  signedOn: null,
  ...o,
});
const decision = {
  id: 'd1',
  refundAmountEur: '4250.00',
  receivedOn: '2026-11-02',
};
const kase = (o: Partial<RefundCase> = {}): RefundCase => ({
  claimId: 'c1',
  today: '2026-11-12',
  closures: new Set(),
  days: DEFAULT_REFUND_DOCUMENTS,
  decision: null,
  releases: [release()],
  noted: { fundsOn: null, decisionOn: null },
  ...o,
});
const at = (today: string, o: Partial<RefundCase> = {}) =>
  refundItems(kase({ today, ...o }))[0];

describe('refundItems', () => {
  it('spec example: credit Mon 2 Nov, alert Thu 12 Nov, escalation Wed 18 Nov', () => {
    expect(at('2026-11-02')).toMatchObject({ workingDay: 0, phase: 'waiting' });
    expect(at('2026-11-11')).toMatchObject({ workingDay: 7, phase: 'waiting' });
    expect(at('2026-11-12')).toMatchObject({
      key: 'missing_decision:r1',
      kind: 'decision',
      workingDay: 8,
      phase: 'due',
      alertOn: '2026-11-12',
      escalateOn: '2026-11-18',
    });
    expect(at('2026-11-17').phase).toBe('due');
    expect(at('2026-11-18')).toMatchObject({
      workingDay: 12,
      phase: 'escalated',
    });
  });

  it('closed days do not count', () => {
    expect(
      at('2026-11-12', { closures: new Set(['2026-11-04']) })
    ).toMatchObject({ workingDay: 7, phase: 'waiting', alertOn: '2026-11-13' });
  });

  it('decision without money: counted from its receipt, with its own days', () => {
    const o = {
      decision,
      releases: [],
      days: {
        ...DEFAULT_REFUND_DOCUMENTS,
        missingPayment: { alertDay: 10, escalateDay: 15 },
      },
    };
    expect(at('2026-11-12', o)).toMatchObject({
      key: 'missing_funds:d1',
      kind: 'payment',
      amountEur: 4250,
      phase: 'waiting',
    });
    expect(at('2026-11-16', o).phase).toBe('due');
  });

  it('a refusal has no payment to wait for', () => {
    expect(
      refundItems(
        kase({
          releases: [],
          decision: { ...decision, refundAmountEur: '0.00' },
        })
      )
    ).toEqual([]);
  });

  it('matched: nothing outstanding', () => {
    expect(
      refundItems(
        kase({
          decision,
          releases: [release({ matched: true, decisionId: 'd1' })],
        })
      )
    ).toEqual([]);
  });

  it('both there, amounts differ: reconcile at once instead of waiting', () => {
    const item = at('2026-11-03', {
      decision: { ...decision, refundAmountEur: '4300.00' },
    });
    expect(item).toMatchObject({
      key: 'award_mismatch:r1',
      phase: 'reconcile',
      amountEur: 4250,
      otherAmountEur: 4300,
    });
  });

  it('a further credit waits for its own decision', () => {
    const items = refundItems(
      kase({
        decision,
        releases: [
          release({ status: 'signed', matched: true, decisionId: 'd1' }),
          release({ id: 'r2', valueDate: '2026-11-10' }),
        ],
      })
    );
    expect(items.map((i) => i.key)).toEqual(['missing_decision:r2']);
  });

  it('a payout signed before matching existed uses up its decision', () => {
    const signed = release({ status: 'signed', signedOn: '2026-11-05' });
    expect(refundItems(kase({ decision, releases: [signed] }))).toEqual([]);
    // A later decision is a new award without its payment.
    expect(
      refundItems(
        kase({
          decision: { ...decision, id: 'd2', receivedOn: '2026-11-09' },
          releases: [signed],
        })
      ).map((i) => i.key)
    ).toEqual(['missing_funds:d2']);
  });

  it('a cancelled release does not count', () => {
    expect(
      refundItems(kase({ releases: [release({ status: 'cancelled' })] }))
    ).toEqual([]);
  });

  it('a payment noted on the case without a recorded credit is tracked', () => {
    const noted = { fundsOn: '2026-11-02', decisionOn: null };
    expect(at('2026-11-12', { releases: [], noted })).toMatchObject({
      key: 'missing_decision:case:c1',
      phase: 'due',
      amountEur: null,
    });
    expect(
      refundItems(
        kase({ releases: [], noted: { ...noted, decisionOn: '2026-11-05' } })
      )
    ).toEqual([]);
  });
});

describe('refundTask', () => {
  const task = (today: string, o: Partial<RefundCase> = {}) =>
    refundTask(at(today, o), '06152-26', DEFAULT_REFUND_DOCUMENTS);

  it('nothing on working days 1 to 7', () => {
    expect(task('2026-11-11')).toBeNull();
  });

  it('day 8 names the case, never the client', () => {
    expect(task('2026-11-12')).toEqual({
      task: 'missing_decision',
      title: 'Missing Bescheid · 06152-26',
      detail:
        'Escrow payment received on 2 November 2026. No matching refund decision after 7 working days. Check unmatched documents and record the next follow-up.',
      escalate: false,
    });
  });

  it('day 12 escalates the same task', () => {
    expect(task('2026-11-18')).toMatchObject({
      title: 'Missing Bescheid · 06152-26',
      escalate: true,
    });
  });

  it('missing payment and a mismatch have their own wording', () => {
    expect(task('2026-11-12', { decision, releases: [] })).toMatchObject({
      task: 'missing_funds',
      title: 'Missing payment · 06152-26',
    });
    const m = task('2026-11-03', {
      decision: { ...decision, refundAmountEur: '4300.00' },
    });
    expect(m).toMatchObject({ task: 'award_mismatch', escalate: false });
    expect(m!.detail).toContain('awards €4,300.00, but €4,250.00');
  });

  it('falls back to a short case number', () => {
    expect(caseReference({ id: 'abcdef12-0000', lawFirmRef: null })).toBe(
      'ABCDEF12'
    );
  });
});

describe('cases closed before v1.5', () => {
  const rows = (status: string, releases: object[] = []) =>
    refundItems(
      refundCase({
        claimId: 'c1',
        today: '2026-12-21',
        closures: new Set(),
        days: DEFAULT_REFUND_DOCUMENTS,
        decision: {
          id: 'd1',
          refundAmountEur: '4250.00',
          receivedAt: '2026-10-01',
          atlaesReceivedAt: null,
          createdAt: new Date('2026-10-01T10:00:00Z'),
          awardBasis: null,
          priorAwardEur: null,
        },
        releases,
        status,
        fundsReceivedAt: null,
        decisionReceivedAt: null,
      } as unknown as Parameters<typeof refundCase>[0])
    );
  it('a finished case without a payout here is not chased', () => {
    expect(rows('completed')).toEqual([]);
    expect(rows('submitted')).toMatchObject([{ kind: 'payment' }]);
  });
});
