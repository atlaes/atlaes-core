import { describe, expect, it } from 'vitest';
import {
  countsOf,
  nextActionFor,
  overviewStatusLabel,
  stallAlert,
  type OverviewRow,
} from './overview';

const row = (o: Partial<OverviewRow>): OverviewRow => ({
  claimId: 'c',
  releaseId: Math.random().toString(36),
  payoutId: 'abcd1234',
  clientName: 'Lea',
  netEur: 6768.32,
  signedAt: '2026-12-18T08:00:00Z',
  method: 'SEPA',
  methodName: 'SEPA in EUR',
  currency: 'EUR',
  destination: 'Germany · IBAN ending 3000',
  sentOn: null,
  fundedOn: null,
  expectedArrival: null,
  receivedOn: null,
  parts: { sent: 0, total: 1 },
  status: 'preparing',
  statusLabel: 'Awaiting Vividius transfer',
  progress: null,
  outstandingEur: 6768.32,
  reason: null,
  nextAction: '',
  owner: null,
  nextFollowUpOn: null,
  alerts: [],
  summary: null,
  ...o,
});

describe('payouts overview counters (v1.6 H01)', () => {
  it('counts open, attention and only a real estimate for today', () => {
    const today = '2026-12-22';
    const rows = [
      row({}),
      row({ status: 'in_transit', expectedArrival: today }),
      // A passed or later estimate is not "expected today".
      row({ status: 'in_transit', expectedArrival: '2026-12-21' }),
      row({ status: 'not_received' }),
      row({ status: 'on_hold', alerts: ['Payout hold'] }),
      row({ status: 'received', expectedArrival: today }),
      // Completed without an answer: not open any more.
      row({ status: 'completed' }),
    ];
    expect(countsOf(rows, today)).toEqual({
      open: 5,
      attention: 2,
      expectedToday: 1,
    });
  });

  it('names the stage as the handover does', () => {
    expect(
      (
        [
          ['preparing', 'SEPA'],
          ['part_sent', 'FX'],
          ['funding', 'FX'],
          ['in_transit', 'SWIFT'],
          ['on_hold', 'SEPA'],
          ['not_received', 'SEPA'],
          ['completed', 'SEPA'],
        ] as const
      ).map(([s, m]) => overviewStatusLabel(s, m))
    ).toEqual([
      'Awaiting Vividius transfer',
      'Partially funded',
      'Awaiting SummitFX dispatch',
      'Transfer sent',
      'On hold',
      'Under investigation',
      'No issue reported',
    ]);
  });

  it('says what to do next', () => {
    const today = '2026-12-22';
    expect(
      nextActionFor(
        {
          status: 'not_received',
          method: 'SEPA',
          summary: 'ready',
          nextFollowUpOn: today,
        },
        today
      )
    ).toMatch(/Follow-up due/);
    expect(
      nextActionFor(
        {
          status: 'in_transit',
          method: 'SEPA',
          summary: 'failed',
          nextFollowUpOn: null,
        },
        today
      )
    ).toBe('Create the payment summary');
    expect(
      nextActionFor(
        {
          status: 'preparing',
          method: 'FX',
          summary: null,
          nextFollowUpOn: null,
        },
        today
      )
    ).toMatch(/fund SummitFX/);
  });
});

describe('stalled SummitFX payouts', () => {
  // Funded on Wednesday 23 Dec; 25 Dec is a holiday, 26 and 27 a weekend.
  const closures = new Set(['2026-12-25', '2026-12-26']);
  const funded = { status: 'funding', fundedOn: '2026-12-23' } as const;

  it('alerts after the set working days, closed days skipped', () => {
    expect(stallAlert(funded, '2026-12-24', 2, closures)).toBeNull();
    expect(stallAlert(funded, '2026-12-27', 2, closures)).toBeNull();
    expect(stallAlert(funded, '2026-12-28', 2, closures)).toBe(
      'SummitFX: no dispatch for 2 working days'
    );
    expect(stallAlert(funded, '2026-12-28', 3, closures)).toBeNull();
    expect(stallAlert(funded, '2026-12-24', 1, closures)).toBe(
      'SummitFX: no dispatch for 1 working day'
    );
  });

  it('leaves unfunded, held and dispatched payouts alone', () => {
    const today = '2027-01-15';
    expect(
      stallAlert({ status: 'preparing', fundedOn: null }, today, 2, closures)
    ).toBeNull();
    for (const status of ['on_hold', 'in_transit', 'received'] as const)
      expect(
        stallAlert({ status, fundedOn: '2026-12-23' }, today, 2, closures)
      ).toBeNull();
  });
});
