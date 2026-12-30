/** The admin's payout list and detail; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  METHOD_NAMES,
  bankChangeStep,
  filterPayouts,
  listWarnings,
  payoutHref,
  type PayoutFilter,
} from '../../../../apps/admin/lib/payout-detail-rules';
import type { PayoutOverviewRow } from '../../../../apps/admin/lib/payouts-overview-api';
import {
  INSTRUCTION_CHANGED,
  transferBlockedText,
} from '../../../../apps/admin/lib/portal/payout-hold';
import { PAYOUT_METHOD_NAMES } from '../services/payout-flow/method-names';

const row = (id: string, over: Partial<PayoutOverviewRow> = {}) =>
  ({
    claimId: `claim-${id}`,
    releaseId: id,
    payoutId: id,
    clientName: `Client ${id}`,
    destination: 'Germany · IBAN •••• 3000',
    owner: null,
    method: 'SEPA',
    status: 'preparing',
    alerts: [],
    expectedArrival: null,
    receivedOn: null,
    sentOn: null,
    ...over,
  }) as PayoutOverviewRow;
const all: PayoutFilter = {
  tab: 'all',
  focus: null,
  search: '',
  method: 'all',
  status: 'all',
};
const idsOf = (rows: PayoutOverviewRow[], f: Partial<PayoutFilter>) =>
  filterPayouts(rows, { ...all, ...f }, '2027-01-07').map((r) => r.payoutId);

describe('SummitFX list already downloaded', () => {
  const warn = (listedAt: string | null, old: string | null) =>
    listWarnings(
      { listedAt, superseded: [{ version: 1, listedAt: old }] },
      (d) => d
    );
  it('warns for the current and for the replaced account', () => {
    expect(warn(null, null)).toEqual([]);
    expect(warn('2027-01-05', null)).toEqual([
      expect.stringContaining('current account'),
    ]);
    expect(warn(null, '2027-01-04')).toEqual([
      expect.stringMatching(/2027-01-04.*replaced account \(version 1\)/),
    ]);
  });
});

describe('payouts list', () => {
  const rows = [
    row('a'),
    row('b', { status: 'received', receivedOn: '2027-01-02' }),
    row('c', { status: 'completed', sentOn: '2027-01-05' }),
    row('d', {
      status: 'in_transit',
      expectedArrival: '2027-01-07',
      method: 'FX',
      alerts: ['x'],
    }),
    row('e', { status: 'unsigned', statusLabel: 'Unsigned', method: null }),
  ];
  it('a completed payout is history, a reopened one is open', () => {
    expect(idsOf(rows, { tab: 'open' })).toEqual(['a', 'd', 'e']);
    expect(idsOf(rows, { tab: 'history' })).toEqual(['c', 'b']);
  });
  it('filters by counter, method, status and case', () => {
    expect(idsOf(rows, { focus: 'attention' })).toEqual(['d']);
    expect(idsOf(rows, { focus: 'today' })).toEqual(['d']);
    expect(idsOf(rows, { method: 'FX' })).toEqual(['d']);
    expect(idsOf(rows, { status: 'Unsigned' })).toEqual(['e']);
    expect(idsOf(rows, { search: 'CLAIM-B' })).toEqual(['b']);
  });
  it('opens exactly that payout in its claim', () => {
    expect(payoutHref({ claimId: 'c1', releaseId: 'r1' })).toBe(
      '/claims/c1#payout-r1'
    );
  });
  it('names the methods as the server does', () => {
    expect(METHOD_NAMES).toEqual(PAYOUT_METHOD_NAMES);
  });
});

describe('bank change: the next step', () => {
  const hold = (over: object = {}) =>
    ({
      execution: 'not_started',
      reconciledAt: null,
      reopenedAt: null,
      ...over,
    }) as never;
  const step = (over: object) =>
    bankChangeStep({
      hold: null,
      stage: 'nothing_sent',
      signed: true,
      blocked: { request: null, reopen: null, lift: null },
      ...over,
    });
  it('one at a time, never a new instruction once money went out', () => {
    expect(step({})).toBe('request');
    expect(
      step({ blocked: { request: 'sent', reopen: null, lift: null } })
    ).toBe('none');
    expect(step({ hold: hold({ execution: 'uncertain' }) })).toBe('reconcile');
    expect(
      step({ hold: hold({ execution: 'uncertain', reconciledAt: 'x' }) })
    ).toBe('reopen');
    expect(step({ hold: hold(), stage: 'part_sent' })).toBe('settle');
    expect(step({ hold: hold({ reopenedAt: 'x' }), signed: false })).toBe(
      'wait_client'
    );
    expect(step({ hold: hold({ reopenedAt: 'x' }) })).toBe('lift');
  });
});

describe('law firm queue (handover ch. 11)', () => {
  it('says the transfer is stopped, with the reason if there is one', () => {
    expect(transferBlockedText(null)).toBe(
      'Überweisung gesperrt. Bitte nicht überweisen.'
    );
    expect(transferBlockedText(' Neue Bankverbindung ')).toBe(
      'Überweisung gesperrt. Bitte nicht überweisen. Neue Bankverbindung'
    );
    expect(INSTRUCTION_CHANGED).toBe(
      'Die Zahlungsanweisung wurde geändert. Bitte prüfen Sie die aktuellen Angaben.'
    );
  });
});
