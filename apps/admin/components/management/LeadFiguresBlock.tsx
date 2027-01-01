'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  MANAGEMENT_FIGURES_KEY,
  getLeadFigures,
  getLeads,
  type Counts,
  type LeadFilter,
  type PeriodQuery,
} from '@/lib/management-figures-api';
import {
  ELIGIBILITY_KEYS,
  ELIGIBILITY_LABELS,
  LEAD_VIA_LABELS,
  LIMITS,
  PERIOD_LABELS,
  changeText,
  comparisonText,
  windowText,
  type PeriodKind,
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

interface Opened {
  title: string;
  query: PeriodQuery;
  filter: LeadFilter;
}

/** New leads, where they came from and what the check said at the start. */
export function LeadFiguresBlock(props: PeriodProps) {
  const { query, control } = usePeriod(props);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'leads', query],
    queryFn: () => getLeadFigures(query),
  });
  const f = q.data;
  const show = (title: string, filter: LeadFilter, period = query.period) =>
    setOpened({ title, filter, query: { ...query, period } });

  const row = (r: Counts, title: string, filter: LeadFilter) => (
    <>
      <Td align="right">
        <Count n={r.total} onClick={() => show(title, filter)} />
      </Td>
      {ELIGIBILITY_KEYS.map((e) => (
        <Td key={e} align="right">
          <Count
            n={r[e]}
            onClick={() =>
              show(`${title}: ${ELIGIBILITY_LABELS[e].toLowerCase()}`, {
                ...filter,
                eligibility: e,
              })
            }
          />
        </Td>
      ))}
    </>
  );

  return (
    <FiguresBlock
      title="New leads"
      intro="One per person and refund, on the first enquiry, review request, reminder request or sign-up. Source and eligibility are those of that first contact."
      observedAt={f?.observedAt}
      control={control}
      query={q}
    >
      {f && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(PERIOD_LABELS) as PeriodKind[]).map((k) => (
              <StatTile
                key={k}
                label={`${PERIOD_LABELS[k]}: ${windowText(f.totals[k].period.current)}`}
                value={f.totals[k].count}
                hint={comparisonText(
                  f.totals[k].change,
                  f.totals[k].previousCount,
                  f.totals[k].period
                )}
                onClick={() =>
                  show(
                    `Leads, ${windowText(f.totals[k].period.current)}`,
                    {},
                    k
                  )
                }
              />
            ))}
          </div>
          <Limits lines={LIMITS.leads} />
          <h3 className="mb-2 mt-5 text-sm font-medium text-gray-900">
            Lead sources, {windowText(f.period.current)}
          </h3>
          {f.sources.length === 0 ? (
            <p className="text-sm text-gray-500">No leads in this period.</p>
          ) : (
            <Table>
              <TableHead>
                <Th>Source</Th>
                <Th align="right">Total</Th>
                {ELIGIBILITY_KEYS.map((e) => (
                  <Th key={e} align="right">
                    {ELIGIBILITY_LABELS[e]}
                  </Th>
                ))}
                <Th align="right">Before</Th>
                <Th align="right">Change</Th>
              </TableHead>
              <TableBody>
                {f.affiliates.total > 0 && (
                  <tr className="font-medium">
                    <Td>All affiliates</Td>
                    {row(f.affiliates, 'All affiliates', { affiliates: true })}
                    <Td />
                    <Td />
                  </tr>
                )}
                {f.sources.map((s) => (
                  <Fragment key={s.key}>
                    <tr>
                      <Td nowrap={false}>
                        {s.kind === 'unknown' || s.details.length === 0 ? (
                          s.label
                        ) : (
                          <button
                            type="button"
                            aria-expanded={expanded === s.key}
                            className="text-left hover:underline"
                            onClick={() =>
                              setExpanded(expanded === s.key ? null : s.key)
                            }
                          >
                            {expanded === s.key ? '▾' : '▸'} {s.label}
                          </button>
                        )}
                        {s.kind === 'affiliate' && (
                          <span className="ml-2 text-xs text-gray-500">
                            Affiliate
                          </span>
                        )}
                      </Td>
                      {row(s, s.label, { source: s.key })}
                      <Td align="right">{s.previousTotal ?? '—'}</Td>
                      <Td align="right">{changeText(s.change)}</Td>
                    </tr>
                    {expanded === s.key &&
                      s.details.map((d) => (
                        <tr key={d.key} className="bg-gray-50">
                          <Td nowrap={false} className="pl-8">
                            {d.label}
                          </Td>
                          {row(d, `${s.label}, ${d.label}`, {
                            source: s.key,
                            detail: d.key,
                          })}
                          <Td />
                          <Td />
                        </tr>
                      ))}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          )}
          {opened && (
            <Leads
              key={JSON.stringify(opened)}
              {...opened}
              onClose={() => setOpened(null)}
            />
          )}
        </>
      )}
    </FiguresBlock>
  );
}

function Count({ n, onClick }: { n: number; onClick: () => void }) {
  if (!n) return <span className="text-gray-400">0</span>;
  return (
    <button type="button" onClick={onClick} className="hover:underline">
      {n}
    </button>
  );
}

function Leads({
  title,
  query,
  filter,
  onClose,
}: Opened & { onClose: () => void }) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'lead-list', query, filter, page],
    queryFn: () => getLeads({ ...query, ...filter, page }),
    placeholderData: keepPreviousData,
  });
  return (
    <Records title={title} query={q} total={q.data?.total} onClose={onClose}>
      <Table>
        <TableHead>
          <Th>First contact</Th>
          <Th>Person</Th>
          <Th>By</Th>
          <Th>Source</Th>
          <Th>Eligibility then</Th>
        </TableHead>
        <TableBody>
          {q.data?.rows.map((l) => (
            <tr key={l.id}>
              <Td>
                {dayText(l.at.slice(0, 10))}, {l.at.slice(11, 16)}
              </Td>
              <Td>
                {l.claimId ? (
                  <Link
                    href={`/claims/${l.claimId}`}
                    className="text-gray-900 hover:underline"
                  >
                    {l.name ?? l.email}
                  </Link>
                ) : (
                  (l.name ?? l.email)
                )}
                {l.name && (
                  <div className="text-xs text-gray-500">{l.email}</div>
                )}
              </Td>
              <Td>
                {LEAD_VIA_LABELS[l.via] ?? l.via}
                {l.refund === 'survivor' && ' (surviving spouse)'}
              </Td>
              <Td nowrap={false}>
                {l.source.label}
                {l.source.detailLabel !== l.source.label && (
                  <div className="text-xs text-gray-500">
                    {l.source.detailLabel}
                  </div>
                )}
              </Td>
              <Td>{ELIGIBILITY_LABELS[l.eligibility]}</Td>
            </tr>
          ))}
        </TableBody>
      </Table>
      {q.data && <Pagination {...q.data} onPage={setPage} />}
    </Records>
  );
}
