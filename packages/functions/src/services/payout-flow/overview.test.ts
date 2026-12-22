import { describe, expect, it } from 'vitest';
import { countsOf, nextActionFor, type OverviewRow } from './overview';

const row = (o: Partial<OverviewRow>): OverviewRow => ({
  claimId: 'c',
  releaseId: Math.random().toString(36),
  payoutId: 'abcd1234',
  clientName: 'Lea',
  netEur: 6768.32,
  signedAt: '2026-12-18T08:00:00Z',
  method: 'SEPA',
  currency: 'EUR',
  destination: 'Germany · IBAN ending 3000',
  sentOn: null,
  fundedOn: null,
  expectedArrival: null,
  receivedOn: null,
  parts: { sent: 0, total: 1 },
  status: 'preparing',
  statusLabel: 'Preparing',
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
    ];
    expect(countsOf(rows, today)).toEqual({
      open: 5,
      attention: 2,
      expectedToday: 1,
    });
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
