'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  MANAGEMENT_FIGURES_KEY,
  getEstimates,
  getPipelineFigures,
  getPipelineOrders,
  setEstimate,
  type PipelineFilter,
  type PipelineOrder,
  type PipelineTotal,
} from '@/lib/management-figures-api';
import {
  ESTIMATE_LABELS,
  LIMITS,
  amountOf,
  euros,
  several,
} from '@/lib/management-figures-rules';
import { dayText } from '@/lib/management-rules';
import {
  Button,
  ErrorText,
  Field,
  Pagination,
  StatTile,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  inputClass,
} from '@/components/ui';
import { FiguresBlock, Limits, Records } from './parts';

interface Open {
  title: string;
  filter: PipelineFilter;
}

/** What the open orders are expected to bring. As of now, so no period. */
export function PipelineFiguresBlock() {
  const [open, setOpen] = useState<Open | null>(null);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'pipeline'],
    queryFn: getPipelineFigures,
  });
  const f = q.data?.figures;
  const toggle = (next: Open) =>
    setOpen(open?.title === next.title ? null : next);
  const group = (label: string, t: PipelineTotal, filter: PipelineFilter) => (
    <StatTile
      key={label}
      label={label}
      value={euros(t.revenueCents)}
      hint={`Net revenue expected from ${euros(t.refundCents)} of refunds, ${t.withEstimate} of ${t.orders} orders`}
      active={open?.title === label}
      onClick={() => toggle({ title: label, filter })}
    />
  );
  return (
    <FiguresBlock
      title="Pipeline"
      intro="An estimate of what open orders still bring to ATLAES without VAT, less what is invoiced. Leads and drafts are not included."
      observedAt={q.data?.observedAt}
      query={q}
    >
      {f && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {group('Active orders', f.active, { group: 'active' })}
            {group('Future eligibility', f.future, { group: 'future' })}
            {group('All open orders', f.combined, {})}
            <StatTile
              label="Without an estimate"
              value={f.combined.withoutEstimate}
              hint="Not in the amounts"
              active={open?.title === 'Without an estimate'}
              onClick={() =>
                toggle({
                  title: 'Without an estimate',
                  filter: { estimate: 'without' },
                })
              }
            />
          </div>
          <Limits lines={LIMITS.pipeline} />
          {f.bases.length > 0 && (
            <p className="mt-2 text-sm text-gray-500">
              Refunds expected, by source:{' '}
              {f.bases
                .map(
                  (b) =>
                    `${ESTIMATE_LABELS[b.basis]} ${euros(b.refundCents)} (${b.orders})`
                )
                .join(' · ')}
            </p>
          )}
          {!!q.data?.leftOut.rejected && (
            <p className="mt-1 text-sm text-gray-500">
              Left out: {several(q.data.leftOut.rejected, 'order', 'orders')}{' '}
              the pension office rejected, with no date for a new application.
            </p>
          )}
          {!!q.data?.leftOut.nothingLeft && (
            <p className="mt-1 text-sm text-gray-500">
              Left out: {several(q.data.leftOut.nothingLeft, 'order', 'orders')}{' '}
              with nothing left to invoice.
            </p>
          )}
          {open && (
            <Orders key={open.title} {...open} onClose={() => setOpen(null)} />
          )}
        </>
      )}
    </FiguresBlock>
  );
}

function Orders({ title, filter, onClose }: Open & { onClose: () => void }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'pipeline-list', filter, page],
    queryFn: () => getPipelineOrders({ ...filter, page }),
    placeholderData: keepPreviousData,
  });
  const edited = q.data?.rows.find((r) => r.claimId === editing);
  return (
    <Records title={title} query={q} total={q.data?.total} onClose={onClose}>
      {edited && (
        <EstimateForm
          key={edited.claimId}
          order={edited}
          onDone={() => setEditing(null)}
        />
      )}
      <Table>
        <TableHead>
          <Th>Client</Th>
          <Th>Ordered</Th>
          <Th>Can be filed from</Th>
          <Th>Expected refund</Th>
          <Th align="right">Invoiced</Th>
          <Th align="right">Refund still expected</Th>
          <Th align="right">Net revenue expected</Th>
          <Th />
        </TableHead>
        <TableBody>
          {q.data?.rows.map((r) => (
            <tr key={r.claimId}>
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
              <Td>{r.orderedOn ? dayText(r.orderedOn) : '—'}</Td>
              <Td>
                {r.group === 'future' && r.fileFrom
                  ? dayText(r.fileFrom)
                  : 'Now'}
              </Td>
              <Td nowrap={false}>
                {r.estimate ? (
                  <>
                    {euros(r.estimate.totalCents)}
                    <div className="text-xs text-gray-500">
                      {ESTIMATE_LABELS[r.estimate.basis]}
                      {r.estimate.on && `, ${dayText(r.estimate.on)}`}
                    </div>
                  </>
                ) : (
                  <span className="text-amber-800">No estimate</span>
                )}
              </Td>
              <Td align="right">{euros(r.invoicedCents)}</Td>
              <Td align="right">
                {r.remainingRefundCents === null
                  ? '—'
                  : euros(r.remainingRefundCents)}
              </Td>
              <Td align="right">
                {r.remainingRevenueCents === null
                  ? '—'
                  : euros(r.remainingRevenueCents)}
              </Td>
              <Td align="right">
                <Button size="sm" onClick={() => setEditing(r.claimId)}>
                  {r.staff ? 'Change' : 'Enter'} estimate
                </Button>
              </Td>
            </tr>
          ))}
        </TableBody>
      </Table>
      {q.data && <Pagination {...q.data} onPage={setPage} />}
    </Records>
  );
}

function EstimateForm({
  order,
  onDone,
}: {
  order: PipelineOrder;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(order.staff?.amountEur ?? '');
  const [reason, setReason] = useState('');
  const client = useQueryClient();
  const history = useQuery({
    queryKey: [...MANAGEMENT_FIGURES_KEY, 'estimates', order.claimId],
    queryFn: () => getEstimates(order.claimId),
  });
  const save = useMutation({
    mutationFn: (amountEur: number | null) =>
      setEstimate(order.claimId, { amountEur, reason: reason.trim() }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: MANAGEMENT_FIGURES_KEY });
      onDone();
    },
  });
  const value = amountOf(amount);
  const reasoned = reason.trim().length >= 3;
  return (
    <form
      className="space-y-3 border-t border-gray-200 bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (value !== null && reasoned) save.mutate(value);
      }}
    >
      <p className="text-sm text-gray-700">
        Expected refund for{' '}
        {order.claimant || `claim ${order.claimId.slice(0, 8)}`}. Used for the
        pipeline only: the client does not see it and no fee or payout changes.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Gross refund of the whole case (EUR)"
          hint="For example 12,345.60"
        >
          <input
            className={inputClass}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="Reason">
          <input
            className={inputClass}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </div>
      {amount.trim() !== '' && value === null && (
        <p className="text-sm text-amber-800">
          Write the amount with a point before the cents.
        </p>
      )}
      {!!save.error && (
        <ErrorText error={save.error} fallback="Could not save the value" />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={value === null || !reasoned || save.isPending}
        >
          Save
        </Button>
        {order.staff && (
          <Button
            type="button"
            disabled={!reasoned || save.isPending}
            onClick={() => save.mutate(null)}
          >
            Take the staff value back
          </Button>
        )}
        <Button type="button" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {!!history.data?.entries.length && (
        <ul className="text-xs text-gray-500">
          {history.data.entries.map((e) => (
            <li key={e.id}>
              {dayText(e.at)}:{' '}
              {e.amountCents === null ? 'Taken back' : euros(e.amountCents)},{' '}
              {e.reason}
              {e.by && ` (${e.by})`}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
