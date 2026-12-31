/**
 * What the payout list and detail show, apart from React. Tested in
 * packages/functions/src/utils/payout-detail-rules.test.ts (this app has no
 * test runner), so import types only.
 */
import type { BankChangeView } from './payout-detail-api';
import type { PayoutOverviewRow } from './payouts-overview-api';

/** Names for staff; the server has the same (method-names.ts). */
export const METHOD_NAMES: Record<string, string> = {
  A: 'SEPA in EUR',
  B: 'SummitFX managed conversion',
  C: 'SWIFT in EUR',
};

export const payoutAnchor = (releaseId: string) => `payout-${releaseId}`;

/** Opens exactly this payout inside its claim. */
export const payoutHref = (r: { claimId: string; releaseId: string }) =>
  `/claims/${r.claimId}#${payoutAnchor(r.releaseId)}`;

export type PayoutTab = 'open' | 'history' | 'all';
export type PayoutFocus = null | 'attention' | 'today';

export const payoutDone = (r: Pick<PayoutOverviewRow, 'status'>) =>
  r.status === 'received' || r.status === 'completed';

export interface PayoutFilter {
  tab: PayoutTab;
  focus: PayoutFocus;
  search: string;
  method: string;
  /** Its label: one stage has another name for a conversion. */
  status: string;
}

export function filterPayouts(
  rows: PayoutOverviewRow[],
  f: PayoutFilter,
  today: string
): PayoutOverviewRow[] {
  const s = f.search.trim().toLowerCase();
  const list = rows.filter((r) => {
    if (f.tab === 'open' && payoutDone(r)) return false;
    if (f.tab === 'history' && !payoutDone(r)) return false;
    if (
      f.focus === 'attention' &&
      !(r.alerts.length || r.status === 'not_received')
    )
      return false;
    if (
      f.focus === 'today' &&
      !(
        r.expectedArrival === today &&
        (r.status === 'in_transit' || r.status === 'part_sent')
      )
    )
      return false;
    if (f.method !== 'all' && r.method !== f.method) return false;
    if (f.status !== 'all' && r.statusLabel !== f.status) return false;
    return (
      !s ||
      [r.payoutId, r.clientName, r.destination, r.owner ?? '', r.claimId]
        .join(' ')
        .toLowerCase()
        .includes(s)
    );
  });
  const ended = (r: PayoutOverviewRow) => r.receivedOn ?? r.sentOn ?? '';
  // Open: oldest signature first. History: newest receipt first.
  return f.tab === 'history'
    ? [...list].sort((a, b) => ended(b).localeCompare(ended(a)))
    : list;
}

export type BankChangeStep =
  | 'request'
  | 'reconcile'
  | 'reopen'
  | 'wait_client'
  | 'settle'
  | 'lift'
  | 'none';

/**
 * The one step the panel offers now. The server checks it again; what it
 * refuses comes with its reason in `blocked`.
 */
export function bankChangeStep(
  v: Pick<BankChangeView, 'hold' | 'blocked' | 'signed' | 'stage'>
): BankChangeStep {
  const h = v.hold;
  if (!h) return v.blocked.request ? 'none' : 'request';
  if (h.execution === 'uncertain' && !h.reconciledAt) return 'reconcile';
  if (h.reopenedAt) return v.signed ? 'lift' : 'wait_client';
  // Money is out: no new instruction for the whole amount.
  return v.stage === 'nothing_sent' ? 'reopen' : 'settle';
}

/**
 * The SummitFX list with an account of this payout has left the platform:
 * a bank change here does not reach a file somebody already has.
 */
export function listWarnings(
  v: Pick<BankChangeView, 'listedAt' | 'superseded'>,
  date: (iso: string) => string
): string[] {
  const out = v.superseded
    .filter((i) => i.listedAt)
    .map(
      (i) =>
        `SummitFX has had the replaced account (version ${i.version}) since ${date(i.listedAt!)}, from the list or the portal. Make sure SummitFX does not pay to it.`
    );
  if (v.listedAt)
    out.unshift(
      `SummitFX has had this payout with its current account since ${date(v.listedAt)}, from the list or the portal. If the account changes, tell SummitFX not to use it.`
    );
  return out;
}
