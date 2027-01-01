'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPortalHistory,
  getPortalMe,
  getPortalPayouts,
  type HistoryItem,
  type PortalItem,
  type PortalQueue,
} from '@/lib/summitfx-portal-api';
import {
  QUEUES,
  nextStep,
  queueItems,
  waitingItems,
} from '@/lib/summitfx-portal-rules';
import { PayoutPanel, eur, money } from '@/components/summitfx/PayoutPanel';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Pill,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

type Tab = PortalQueue | 'waiting' | 'history';
const TABS: Tab[] = ['setup', 'booking', 'dispatch', 'waiting', 'history'];

export default function PaymentPortalPage() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'setup';
  const payoutId = params.get('payout');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(typed), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const list = useQuery({
    queryKey: ['payment-portal', 'payouts', search],
    queryFn: () => getPortalPayouts(search),
    enabled: !payoutId,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const me = useQuery({
    queryKey: ['payment-portal-me'],
    queryFn: getPortalMe,
  });
  const history = useQuery({
    queryKey: ['payment-portal', 'history', search],
    queryFn: () => getPortalHistory(search),
    enabled: !payoutId && tab === 'history',
    staleTime: 0,
  });

  const go = (next: { tab?: Tab; payout?: string }) => {
    const p = new URLSearchParams({ tab: next.tab ?? tab });
    if (next.payout) p.set('payout', next.payout);
    router.push(`/summitfx?${p}`);
  };

  if (payoutId)
    return (
      <PayoutPanel
        key={payoutId}
        releaseId={payoutId}
        onBack={() => go({})}
        onChanged={() =>
          queryClient.invalidateQueries({ queryKey: ['payment-portal'] })
        }
      />
    );

  const items = list.data?.items ?? [];
  const tabs: { key: Tab; label: string; count?: number }[] = [
    ...QUEUES.map((q) => ({
      key: q.key as Tab,
      label: q.label,
      count: queueItems(items, q.key).length,
    })),
    {
      key: 'waiting',
      label: 'Waiting for funding',
      count: waitingItems(items).length,
    },
    { key: 'history', label: 'Sent' },
  ];
  const shown =
    tab === 'history'
      ? []
      : tab === 'waiting'
        ? waitingItems(items)
        : queueItems(items, tab);

  return (
    <div>
      <PageHeader
        title="Payouts"
        subtitle="Carry out each step with SummitFX first, then record it here."
      />
      {!!list.data?.stopped.length && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <p className="font-medium">
            Stopped: do not carry out these payments.
          </p>
          <p>
            Payout {list.data.stopped.join(', ')}. The payout is on hold, was
            cancelled or gets a new recipient. If you have already sent one of
            them, tell Germany Pension Refund at once.
          </p>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" className="flex flex-wrap gap-1">
          {tabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => go({ tab: t.key })}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                tab === t.key
                  ? 'bg-brand-light text-brand-dark'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {t.label}
              {t.count !== undefined && list.data ? ` (${t.count})` : ''}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search"
          placeholder="Payout ID, recipient or reference"
          className={`${inputClass} sm:w-72`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
      <div className="rounded-lg bg-white">
        {tab === 'history' ? (
          history.isLoading ? (
            <Spinner full />
          ) : history.isError ? (
            <ErrorText error={history.error} fallback="Could not load" />
          ) : (
            <HistoryTable
              rows={history.data ?? []}
              days={me.data?.historyDays ?? null}
              onOpen={(id) => go({ payout: id })}
            />
          )
        ) : list.isLoading ? (
          <Spinner full />
        ) : list.isError ? (
          <ErrorText error={list.error} fallback="Could not load the payouts" />
        ) : shown.length === 0 ? (
          <EmptyState
            title={
              QUEUES.find((q) => q.key === tab)?.empty ??
              'No recipient waits for its funding'
            }
          />
        ) : (
          <PayoutTable rows={shown} onOpen={(id) => go({ payout: id })} />
        )}
      </div>
    </div>
  );
}

const openLink = 'font-medium text-brand-dark hover:underline';

function PayoutTable({
  rows,
  onOpen,
}: {
  rows: PortalItem[];
  onOpen: (id: string) => void;
}) {
  return (
    <Table>
      <TableHead>
        <Th>Payout</Th>
        <Th>Recipient</Th>
        <Th align="right">Amount</Th>
        <Th align="right">Funding sent</Th>
        <Th>Next step</Th>
      </TableHead>
      <TableBody>
        {rows.map((r) => (
          <tr key={r.releaseId}>
            <Td>
              <button className={openLink} onClick={() => onOpen(r.releaseId)}>
                {r.payoutId}
              </button>
            </Td>
            <Td nowrap={false}>
              {r.recipient.holder}{' '}
              {r.thirdParty && <Pill tone="info">Third party</Pill>}{' '}
              {r.recipientChanged && <Pill tone="bad">New recipient</Pill>}
              <span className="block text-xs text-gray-500">
                {[
                  r.recipient.country,
                  r.recipient.currency,
                  r.recipient.accountEnding,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </Td>
            <Td align="right">{eur(r.amountEur)}</Td>
            <Td align="right">{eur(r.funding.receivedEur)}</Td>
            <Td nowrap={false}>
              <StatusDot tone={r.question ? 'wait' : 'info'} wrap>
                {nextStep(r)}
              </StatusDot>
            </Td>
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}

function HistoryTable({
  rows,
  days,
  onOpen,
}: {
  rows: HistoryItem[];
  days: number | null;
  onOpen: (id: string) => void;
}) {
  return (
    <>
      <p className="px-3 py-2 text-xs text-gray-500">
        Payments you confirmed{days ? ` in the last ${days} days` : ''}. For
        older ones, ask Germany Pension Refund.
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No payments" />
      ) : (
        <Table>
          <TableHead>
            <Th>Payout</Th>
            <Th>Recipient</Th>
            <Th align="right">Exchanged</Th>
            <Th align="right">Sent</Th>
            <Th>Date</Th>
          </TableHead>
          <TableBody>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>
                  <button
                    className={openLink}
                    onClick={() => onOpen(r.releaseId)}
                  >
                    {r.payoutId}
                  </button>
                </Td>
                <Td nowrap={false}>
                  {r.recipient
                    ? `${r.recipient.holder} ${r.recipient.accountEnding ?? ''}`
                    : 'Replaced since'}
                </Td>
                <Td align="right">{eur(r.amountEur)}</Td>
                <Td align="right">{money(r.amount, r.currency)}</Td>
                <Td>{formatDate(r.sentOn)}</Td>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
