'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  MANAGEMENT_FIGURES_KEY,
  getRevenueFigures,
  getRevenueLines,
  type DocumentKind,
  type PeriodQuery,
} from '@/lib/management-figures-api';
import {
  LIMITS,
  comparisonText,
  euros,
  several,
  windowText,
} from '@/lib/management-figures-rules';
import { dayText } from '@/lib/management-rules';
import {
  Pagination,
  StatTile,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
} from '@/components/ui';
import {
  FiguresBlock,
  Limits,
  Records,
  usePeriod,
  type PeriodProps,
} from './parts';

type List = DocumentKind | 'all';
const TITLES: Record<List, string> = {
  all: 'Invoices and corrections',
  invoice: 'Invoices',
  cancellation: 'Corrections',
};

/** What ATLAES invoiced without VAT, by invoice date. */
export function RevenueFiguresBlock(props: PeriodProps) {
  const { query, control } = usePeriod(props);
  const [open, setOpen] = useState<List | null>(null);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'revenue', query],
    queryFn: () => getRevenueFigures(query),
  });
  const f = q.data?.figures;
  const toggle = (list: List) => setOpen(open === list ? null : list);
  return (
    <FiguresBlock
      title="Net revenue"
      intro="Issued ATLAES invoices by invoice date, less issued corrections on their own date, without VAT. A transfer or payout does not change it."
      observedAt={q.data?.observedAt}
      control={control}
      query={q}
    >
      {f && (
        <>
          <p className="mb-2 text-sm text-gray-700">
            {windowText(f.period.current, true)}
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile
              label="Net revenue"
              value={euros(f.netCents)}
              hint={comparisonText(
                f.change,
                f.previousNetCents === null ? null : euros(f.previousNetCents),
                f.period,
                true
              )}
              active={open === 'all'}
              onClick={() => toggle('all')}
            />
            <StatTile
              label="Invoices issued"
              value={f.invoices.count}
              hint={euros(f.invoices.netCents)}
              active={open === 'invoice'}
              onClick={() => toggle('invoice')}
            />
            <StatTile
              label="Corrections issued"
              value={f.corrections.count}
              hint={euros(f.corrections.netCents)}
              active={open === 'cancellation'}
              onClick={() => toggle('cancellation')}
            />
          </div>
          <Limits lines={LIMITS.revenue} />
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm text-gray-700 sm:grid-cols-2">
            {(
              [
                ['Gross refunds invoiced for', f.breakdown.refundCents],
                ['Customer fees with VAT', f.breakdown.feeCents],
                ['Kept by the law firm', f.breakdown.firmCents],
                ['ATLAES share with VAT', f.breakdown.atlaesCents],
                ['ATLAES share without VAT', f.breakdown.atlaesNetCents],
                ['Invoiced with VAT', f.grossCents],
              ] as [string, number][]
            ).map(([label, cents]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-gray-500">{label}</dt>
                <dd className="tabular-nums">{euros(cents)}</dd>
              </div>
            ))}
          </dl>
          {f.breakdown.withoutRefund > 0 && (
            <p className="mt-2 text-sm text-gray-500">
              {f.breakdown.withoutRefund} documents name no refund. They are in
              the revenue, not in the refunds, fees and shares.
            </p>
          )}
          {f.unconfirmed > 0 && (
            <p className="mt-2 text-sm text-amber-800">
              {several(
                f.unconfirmed,
                'document of this period is',
                'documents of this period are'
              )}{' '}
              not confirmed as issued in Lexware and not counted. Check the
              failed invoices on the cases.
            </p>
          )}
          {f.correctionsOpen > 0 && (
            <p className="mt-2 text-sm text-amber-800">
              {f.correctionsOpen} cancelled invoices, of any date, have no
              issued correction yet. They still count.
            </p>
          )}
          {open && (
            <Documents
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

function Documents({
  list,
  query,
  onClose,
}: {
  list: List;
  query: PeriodQuery;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'revenue-list', query, list, page],
    queryFn: () =>
      getRevenueLines({
        ...query,
        kind: list === 'all' ? undefined : list,
        page,
      }),
    placeholderData: keepPreviousData,
  });
  const money = (cents: number | null) => (cents === null ? '—' : euros(cents));
  return (
    <Records
      title={TITLES[list]}
      query={q}
      total={q.data?.total}
      onClose={onClose}
    >
      <Table>
        <TableHead>
          <Th>Date</Th>
          <Th>Document</Th>
          <Th>Client</Th>
          <Th align="right">Refund</Th>
          <Th align="right">Fee with VAT</Th>
          <Th align="right">Law firm</Th>
          <Th align="right">With VAT</Th>
          <Th align="right">Net revenue</Th>
        </TableHead>
        <TableBody>
          {q.data?.rows.map((r) => (
            <tr key={r.id}>
              <Td>{dayText(r.date)}</Td>
              <Td>
                {r.pdfUrl ? (
                  <a
                    href={r.pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-gray-900 underline"
                  >
                    {r.number ?? 'Open'}
                  </a>
                ) : (
                  (r.number ?? 'No number')
                )}
                {r.kind === 'cancellation' && (
                  <div className="text-xs text-gray-500">
                    Correction{r.corrects && ` of ${r.corrects}`}
                  </div>
                )}
              </Td>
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
              <Td align="right">{money(r.refundCents)}</Td>
              <Td align="right">{money(r.feeCents)}</Td>
              <Td align="right">{money(r.firmCents)}</Td>
              <Td align="right">{euros(r.grossCents)}</Td>
              <Td align="right">{euros(r.netCents)}</Td>
            </tr>
          ))}
        </TableBody>
      </Table>
      {q.data && <Pagination {...q.data} onPage={setPage} />}
    </Records>
  );
}
