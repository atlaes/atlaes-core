'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  MANAGEMENT_FIGURES_KEY,
  getRefundCredits,
  getRefundFigures,
  type RefundList,
} from '@/lib/management-figures-api';
import {
  comparisonText,
  euros,
  windowText,
} from '@/lib/management-figures-rules';
import {
  Pagination,
  StatTile,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';
import { FiguresBlock, Records, usePeriod, type PeriodProps } from './parts';

/** Refunds that arrived with the law firm, by value date. */
export function RefundFiguresBlock(props: PeriodProps) {
  const { query, control } = usePeriod(props);
  const [open, setOpen] = useState<RefundList | null>(null);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'refunds', query],
    queryFn: () => getRefundFigures(query),
  });
  const f = q.data?.figures;
  const toggle = (list: RefundList) => setOpen(open === list ? null : list);
  return (
    <FiguresBlock
      title="Refunds received"
      intro="Credits booked under Funds received, by value date, each counted once. Refunds recorded only in the external payment sheet are not included."
      observedAt={q.data?.observedAt}
      control={control}
      query={q}
    >
      {f && (
        <>
          <p className="mb-2 text-sm text-gray-700">
            {windowText(f.period.current, true)}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label="Refunds received"
              value={f.count}
              hint={comparisonText(
                f.countChange,
                f.previousCount,
                f.period,
                true
              )}
              active={open === 'counted'}
              onClick={() => toggle('counted')}
            />
            <StatTile
              label="Gross amount"
              value={euros(f.amountCents)}
              hint={comparisonText(
                f.amountChange,
                f.previousAmountCents === null
                  ? null
                  : euros(f.previousAmountCents),
                f.period,
                true
              )}
              active={open === 'counted'}
              onClick={() => toggle('counted')}
            />
            <StatTile
              label="Corrected, not counted"
              value={f.corrected.count}
              hint={euros(f.corrected.amountCents)}
              active={open === 'corrected'}
              onClick={() => toggle('corrected')}
            />
            <StatTile
              label="All refunds on the platform"
              value={euros(f.allTime.amountCents)}
              hint={
                f.allTime.since
                  ? `${f.allTime.count} since ${formatDate(f.allTime.since)}`
                  : 'None recorded yet'
              }
            />
          </div>
          {open && (
            <Credits
              key={`${open}-${JSON.stringify(query)}`}
              list={open}
              query={query}
              onClose={() => setOpen(null)}
            />
          )}
        </>
      )}
    </FiguresBlock>
  );
}

function Credits({
  list,
  query,
  onClose,
}: {
  list: RefundList;
  query: Parameters<typeof getRefundFigures>[0];
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'refund-list', query, list, page],
    queryFn: () => getRefundCredits({ ...query, list, page }),
    placeholderData: keepPreviousData,
  });
  return (
    <Records
      title={list === 'counted' ? 'Credits counted' : 'Credits not counted'}
      query={q}
      total={q.data?.total}
      onClose={onClose}
    >
      <Table>
        <TableHead>
          <Th>Value date</Th>
          <Th>Client</Th>
          <Th>Reference</Th>
          <Th align="right">Gross amount</Th>
          {list === 'corrected' && <Th>Correction</Th>}
        </TableHead>
        <TableBody>
          {q.data?.rows.map((r) => (
            <tr key={r.id}>
              <Td>{formatDate(r.valueDate)}</Td>
              <Td>
                <Link
                  href={`/claims/${r.claimId}`}
                  className="text-gray-900 hover:underline"
                >
                  {r.claimant || `Claim ${r.claimId.slice(0, 8)}`}
                </Link>
                {r.caseRef && (
                  <div className="text-xs text-gray-500">AZ {r.caseRef}</div>
                )}
              </Td>
              <Td nowrap={false}>
                {r.reference ?? '—'}
                {r.payer && (
                  <div className="text-xs text-gray-500">{r.payer}</div>
                )}
              </Td>
              <Td align="right">{euros(r.amountCents)}</Td>
              {r.correction && (
                <Td nowrap={false}>
                  {r.correction.kind === 'taken_back'
                    ? 'Taken back from this case'
                    : 'Paid twice by the sender'}
                  {r.correction.on && `, ${formatDate(r.correction.on)}`}
                  {r.correction.reason && (
                    <div className="text-xs text-gray-500">
                      {r.correction.reason}
                    </div>
                  )}
                </Td>
              )}
            </tr>
          ))}
        </TableBody>
      </Table>
      {q.data && <Pagination {...q.data} onPage={setPage} />}
    </Records>
  );
}
