'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import {
  PAYOUT_OVERVIEW_KEY,
  getPayoutOverview,
  type PayoutOverviewRow,
} from '@/lib/payouts-overview-api';
import { payoutHref } from '@/lib/claim-tabs';
import {
  Button,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
  type Tone,
} from '@/components/ui';

/**
 * Payments overview (payout handover v1.6, §4 H01). Customer service sees
 * every signed GPR payout, also those held or outside today's law-firm
 * queue. The counters come from the rows: Open payouts, Needs attention
 * (an alert or an open investigation) and Expected today (only an actual
 * arrival estimate for today). Staff act on the payout itself.
 */

type Tab = 'open' | 'history' | 'all';
type Method = 'all' | PayoutOverviewRow['method'];

const euro = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(
    n
  );

const tone = (r: PayoutOverviewRow): Tone =>
  r.status === 'received'
    ? 'good'
    : r.status === 'not_received' || r.alerts.length
      ? 'bad'
      : r.status === 'on_hold'
        ? 'wait'
        : 'info';

const COLUMNS = [
  'Payout ID',
  'Client',
  'Net EUR',
  'ZE signed',
  'Method',
  'Destination',
  'Sent',
  'Expected',
  'Received',
  'Parts',
  'Status',
  'Next action',
  'Owner',
  'Alert',
] as const;

/** On screen related values share a cell, so the row fits a normal window
 * down to the owner. The CSV keeps one column each, in the order above. */
const TABLE_COLUMNS = [
  'Payout',
  'Alert',
  'Net EUR',
  'Destination',
  'Dates',
  'Status',
  'Next action',
  'Owner',
];

const dated = (label: string, date: string | null) =>
  date ? (
    <div key={label} className="whitespace-nowrap">
      <span className="text-gray-500">{label}</span> {formatDate(date)}
    </div>
  ) : null;

function csvOf(rows: PayoutOverviewRow[]): string {
  const cell = (v: string | number | null) => {
    const s = v == null ? '' : String(v);
    // Spreadsheet formula injection: a leading = + - @ is read as text.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = rows.map((r) =>
    [
      r.payoutId,
      r.clientName,
      r.netEur.toFixed(2),
      r.signedAt?.slice(0, 10) ?? '',
      r.method === 'FX' ? `FX ${r.currency ?? ''}`.trim() : r.method,
      r.destination,
      r.sentOn,
      r.expectedArrival,
      r.receivedOn,
      `${r.parts.sent}/${r.parts.total}`,
      r.statusLabel,
      r.nextAction,
      r.owner,
      r.alerts.join('; '),
    ]
      .map(cell)
      .join(',')
  );
  return [COLUMNS.join(','), ...lines].join('\n');
}

function download(rows: PayoutOverviewRow[], today: string) {
  const blob = new Blob([csvOf(rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `payouts-${today}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Counter({
  label,
  value,
  active,
  onClick,
}: {
  label: string;
  value: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 rounded-lg border p-4 text-left ${active ? 'border-blue-500 bg-blue-50' : 'border-gray-200 bg-white'}`}
    >
      <div className="text-2xl font-semibold text-gray-900">{value}</div>
      <div className="text-sm text-gray-600">{label}</div>
    </button>
  );
}

export default function PayoutsOverviewPage() {
  const q = useQuery({
    queryKey: PAYOUT_OVERVIEW_KEY,
    queryFn: getPayoutOverview,
    refetchInterval: 60_000,
  });
  const [tab, setTab] = useState<Tab>('open');
  const [focus, setFocus] = useState<null | 'attention' | 'today'>(null);
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState<Method>('all');
  const [status, setStatus] = useState<string>('all');

  // The badge in the menu opens exactly the payouts it counts.
  const params = useSearchParams();
  useEffect(() => {
    if (params.get('focus') !== 'attention') return;
    setTab('open');
    setFocus('attention');
    setSearch('');
    setMethod('all');
    setStatus('all');
  }, [params]);

  const rows = useMemo(() => {
    if (!q.data) return [];
    const { today } = q.data;
    const s = search.trim().toLowerCase();
    const list = q.data.rows.filter((r) => {
      if (tab === 'open' && r.status === 'received') return false;
      if (tab === 'history' && r.status !== 'received') return false;
      if (
        focus === 'attention' &&
        !(r.alerts.length || r.status === 'not_received')
      )
        return false;
      if (
        focus === 'today' &&
        !(
          r.expectedArrival === today &&
          (r.status === 'in_transit' || r.status === 'part_sent')
        )
      )
        return false;
      if (method !== 'all' && r.method !== method) return false;
      if (status !== 'all' && r.status !== status) return false;
      if (
        s &&
        ![r.payoutId, r.clientName, r.destination, r.owner ?? '', r.claimId]
          .join(' ')
          .toLowerCase()
          .includes(s)
      )
        return false;
      return true;
    });
    // Open: oldest signature first. History: newest receipt first.
    return tab === 'history'
      ? [...list].sort((a, b) =>
          (b.receivedOn ?? '').localeCompare(a.receivedOn ?? '')
        )
      : list;
  }, [q.data, tab, focus, search, method, status]);

  const statuses = useMemo(
    () =>
      Array.from(
        new Map((q.data?.rows ?? []).map((r) => [r.status, r.statusLabel]))
      ),
    [q.data]
  );

  return (
    <div>
      <PageHeader
        title="Payouts"
        subtitle="Every signed refund payout, also those on hold or outside today’s law-firm queue."
        actions={
          q.data ? (
            <Button
              variant="secondary"
              onClick={() => download(rows, q.data.today)}
              disabled={!rows.length}
            >
              Export CSV
            </Button>
          ) : null
        }
      />

      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorText error={q.error} fallback="Could not load the payouts" />
      ) : q.data ? (
        <>
          <div className="mb-4 flex gap-3">
            <Counter
              label="Open payouts"
              value={q.data.counts.open}
              active={tab === 'open' && focus === null}
              onClick={() => {
                setTab('open');
                setFocus(null);
              }}
            />
            <Counter
              label="Needs attention"
              value={q.data.counts.attention}
              active={focus === 'attention'}
              onClick={() => {
                setTab('open');
                setFocus('attention');
              }}
            />
            <Counter
              label="Expected today"
              value={q.data.counts.expectedToday}
              active={focus === 'today'}
              onClick={() => {
                setTab('open');
                setFocus('today');
              }}
            />
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            {(['open', 'history', 'all'] as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTab(t);
                  setFocus(null);
                }}
                className={`rounded-md px-3 py-1.5 text-sm ${tab === t ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700'}`}
              >
                {t === 'open' ? 'Open' : t === 'history' ? 'History' : 'All'}
              </button>
            ))}
            <input
              className={`${inputClass} ml-auto w-64`}
              placeholder="Search client, payout ID, owner…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className={`${inputClass} w-36`}
              value={method}
              onChange={(e) => setMethod(e.target.value as Method)}
            >
              <option value="all">All methods</option>
              <option value="SEPA">SEPA</option>
              <option value="SWIFT">SWIFT</option>
              <option value="FX">FX (SummitFX)</option>
            </select>
            <select
              className={`${inputClass} w-44`}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">All statuses</option>
              {statuses.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon={<Send className="h-8 w-8" />}
              title="No payouts here"
              hint="Change the tab or the filters to see more."
            />
          ) : (
            <Table minWidth={640}>
              <TableHead>
                {TABLE_COLUMNS.map((c) => (
                  <Th key={c}>{c}</Th>
                ))}
              </TableHead>
              <TableBody>
                {rows.map((r) => (
                  <tr key={r.releaseId}>
                    <Td nowrap={false}>
                      <Link
                        href={`/claims/${r.claimId}`}
                        className="text-gray-900 hover:underline"
                      >
                        {r.clientName}
                      </Link>
                      <Link
                        href={payoutHref(r.claimId, r.releaseId)}
                        className="block whitespace-nowrap font-mono text-xs text-blue-600 underline"
                      >
                        {r.payoutId}
                      </Link>
                    </Td>
                    <Td nowrap={false} className="text-red-700">
                      {r.alerts.join(', ') || '—'}
                    </Td>
                    <Td align="right">{euro(r.netEur)}</Td>
                    <Td nowrap={false}>
                      <div>{r.destination}</div>
                      <div className="text-xs text-gray-500">
                        {r.method === 'FX'
                          ? `FX ${r.currency ?? ''}`.trim()
                          : r.method}
                      </div>
                    </Td>
                    <Td className="text-xs">
                      {dated('ZE signed', r.signedAt)}
                      {r.method === 'FX' && !r.sentOn
                        ? dated('Funded', r.fundedOn)
                        : null}
                      {dated('Sent', r.sentOn)}
                      {dated('Expected', r.expectedArrival)}
                      {dated('Received', r.receivedOn)}
                    </Td>
                    <Td nowrap={false}>
                      <StatusDot tone={tone(r)} wrap>
                        {r.statusLabel}
                      </StatusDot>
                      {r.parts.total > 1 && (
                        <div className="text-xs text-gray-500">
                          {r.parts.sent} of {r.parts.total} parts
                        </div>
                      )}
                    </Td>
                    <Td nowrap={false}>
                      {r.nextAction}
                      {r.nextFollowUpOn
                        ? ` (by ${formatDate(r.nextFollowUpOn)})`
                        : ''}
                    </Td>
                    <Td nowrap={false} className="break-words">
                      {r.owner ?? '—'}
                    </Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          )}
        </>
      ) : null}
    </div>
  );
}
