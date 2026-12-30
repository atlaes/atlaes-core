'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  downloadPayments,
  FUNDS_KEY,
  getPayments,
} from '@/lib/funds-received-api';
import {
  day,
  eur,
  LINE_STATES,
  overrideText,
  payoutText,
} from '@/lib/funds-received-rules';
import {
  Button,
  EmptyState,
  ErrorText,
  Pagination,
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

const STATES = [
  'matched',
  'assigned',
  'unmatched',
  'dismissed',
  'outside',
] as const;

/** Every incoming credit once, settled or not. */
export function AllPaymentsTab() {
  const can = useCan();
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const filter = { q: text.trim() || undefined, status: status || undefined };
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'payments', filter, page],
    queryFn: () => getPayments({ ...filter, page }),
    placeholderData: keepPreviousData,
  });
  const file = useMutation({
    mutationFn: () => downloadPayments(filter.q, filter.status),
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search payments"
          placeholder="Search payments"
          className={`${inputClass} max-w-sm`}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
        />
        <select
          aria-label="Status"
          className={`${inputClass} max-w-[12rem]`}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {LINE_STATES[s].label}
            </option>
          ))}
        </select>
        {can('finance.view') && (
          <Button disabled={file.isPending} onClick={() => file.mutate()}>
            {file.isPending ? 'Exporting…' : 'Export as CSV'}
          </Button>
        )}
      </div>
      {file.isError && (
        <ErrorText error={file.error} fallback="Could not export" />
      )}
      {list.isLoading && <Spinner />}
      {list.isError && (
        <ErrorText error={list.error} fallback="Could not load the payments" />
      )}
      {list.data?.total === 0 && <EmptyState title="No payments found" />}
      {!!list.data?.payments.length && (
        <>
          <Table minWidth={960}>
            <TableHead>
              <Th>Value date</Th>
              <Th align="right">Amount</Th>
              <Th>Reference and source</Th>
              <Th>Status</Th>
              <Th>Case</Th>
              <Th>Decision</Th>
              <Th>Payout</Th>
            </TableHead>
            <TableBody>
              {list.data.payments.map((p) => (
                <tr key={p.id} className="align-top">
                  <Td>{day(p.valueDate)}</Td>
                  <Td align="right">{eur(p.amount)}</Td>
                  <Td nowrap={false} className="max-w-xs break-words">
                    {p.reference || '(no reference)'}
                    <span className="block text-xs text-gray-500">
                      {p.payer && `${p.payer} · `}
                      {p.importId ? (
                        <Link
                          href={`/payments?tab=statements&statement=${p.importId}`}
                          className="hover:underline"
                        >
                          {p.fileName}, line {p.lineNo}
                        </Link>
                      ) : (
                        'Recorded by hand'
                      )}
                    </span>
                  </Td>
                  <Td>
                    <StatusDot tone={LINE_STATES[p.status].tone}>
                      {LINE_STATES[p.status].label}
                    </StatusDot>
                    {p.overrideReason && (
                      <span className="block whitespace-normal break-words text-xs text-amber-900">
                        {overrideText(p.overrideReason)}
                      </span>
                    )}
                  </Td>
                  <Td nowrap={false}>
                    {p.case ? (
                      <Link
                        href={`/claims/${p.case.claimId}`}
                        className="text-brand-dark hover:underline"
                      >
                        {p.case.name || 'Unnamed case'}
                      </Link>
                    ) : (
                      '—'
                    )}
                    {p.case?.company && (
                      <span className="block text-xs text-gray-500">
                        CompanyPension
                      </span>
                    )}
                  </Td>
                  <Td>
                    {p.decision ? (
                      <>
                        {eur(p.decision.amount)}
                        <span className="block text-xs text-gray-500">
                          published {formatDate(p.decision.publishedAt)}
                        </span>
                      </>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td nowrap={false}>{payoutText(p)}</Td>
                </tr>
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={page}
            limit={list.data.pageSize}
            total={list.data.total}
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}
