'use client';

import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getPartnerReport,
  type PartnerCounts,
  type TermsView,
} from '@/lib/partner-register-api';
import { recentQuarters, termsText } from '@/lib/partner-rules';
import {
  ErrorText,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

const berlinToday = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

/** "3" or "3 (2 count)" when something is left out. */
const counted = (all: number, used: number) =>
  all === used ? String(all) : `${all} (${used} count)`;

function Counts({ c, terms }: { c: PartnerCounts; terms: TermsView }) {
  return (
    <>
      <Td align="right">{counted(c.persons, c.personsCounted)}</Td>
      <Td align="right">{c.websiteOnly}</Td>
      <Td align="right">{counted(c.orders, c.ordersCounted)}</Td>
      <Td align="right">{c.pending}</Td>
      <Td align="right">{counted(c.completed, c.completedCounted)}</Td>
      <Td align="right">{c.closedUnconfirmed}</Td>
      <Td align="right">€{c.feeNetEur}</Td>
      <Td align="right">{c.onHold}</Td>
      <Td nowrap={false}>
        <span className={terms.status === 'missing' ? 'text-amber-700' : ''}>
          {termsText(terms)}
        </span>
      </Td>
    </>
  );
}

/** Partners page: what each partner brought in a quarter. Managers only. */
export function PartnerReportSection() {
  const quarters = recentQuarters(berlinToday());
  const [quarter, setQuarter] = useState(quarters[0]);
  const report = useQuery({
    queryKey: ['admin-partner-report', quarter],
    queryFn: () => getPartnerReport(quarter),
  });
  return (
    <section className="mb-10">
      <h2 className="mb-2 text-base font-semibold text-gray-900">Report</h2>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <select
          aria-label="Quarter"
          value={quarter}
          onChange={(e) => setQuarter(e.target.value)}
          className={`${inputClass} max-w-[10rem]`}
        >
          {quarters.map((q) => (
            <option key={q}>{q}</option>
          ))}
        </select>
        {report.data && (
          <span className="text-sm text-gray-500">
            {formatDate(report.data.from)} to {formatDate(report.data.to)}
          </span>
        )}
      </div>
      {report.isLoading ? (
        <Spinner />
      ) : report.isError || !report.data ? (
        <ErrorText error={report.error} fallback="Could not load the report" />
      ) : (
        <Table minWidth={1100}>
          <TableHead>
            <Th>Partner</Th>
            <Th align="right">New people</Th>
            <Th align="right">Website only</Th>
            <Th align="right">Orders</Th>
            <Th align="right">Pending</Th>
            <Th align="right">Refunds confirmed</Th>
            <Th align="right">Closed, not confirmed</Th>
            <Th align="right">Our fee</Th>
            <Th align="right">In dispute</Th>
            <Th>Terms</Th>
          </TableHead>
          <TableBody>
            {report.data.rows.map((r) => (
              <Fragment key={r.partner}>
                <tr className="font-medium">
                  <Td>
                    {r.label}
                    {r.inactiveSince ? ' (inactive)' : ''}
                  </Td>
                  <Counts c={r} terms={r.terms} />
                </tr>
                {r.placements.length > 1 &&
                  r.placements.map((p) => (
                    <tr key={p.placement ?? ''} className="text-xs">
                      <Td className="pl-8">{p.placement ?? 'no placement'}</Td>
                      <Counts c={p} terms={p.terms} />
                    </tr>
                  ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 max-w-3xl text-xs text-gray-500">
        A person counts once, in the quarter of the first enquiry; asking for a
        guide alone does not count. Website only: no link, tag or placement of
        the partner is known, so it earns no commission. A refund counts on the
        day the client confirmed that the money arrived. Our fee is without VAT
        and only covers refunds that count. The platform does not record whether
        the fee was collected: check that before you pay a partner.
      </p>
    </section>
  );
}
