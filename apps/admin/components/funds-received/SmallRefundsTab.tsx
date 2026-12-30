'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  downloadSmallRefunds,
  FUNDS_KEY,
  getSmallRefunds,
  reopenSmallRefund,
  settleSmallRefunds,
  type SmallRefund,
  type SmallRefunds,
} from '@/lib/funds-received-api';
import { day, eur } from '@/lib/funds-received-rules';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

const mandates = (n: number) => `${n} ${n === 1 ? 'mandate' : 'mandates'}`;

/**
 * Yearly settlement with the law firm: from a small first payout the firm
 * keeps nothing back and invoices its fee once a year.
 */
export function SmallRefundsTab() {
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'small-refunds'],
    queryFn: getSmallRefunds,
  });
  const [chosen, setChosen] = useState<number | null>(null);
  if (list.isLoading) return <Spinner />;
  if (!list.data)
    return (
      <ErrorText
        error={list.error}
        fallback="Could not load the small refunds"
      />
    );
  if (!list.data.years.length)
    return (
      <EmptyState
        title="No small refunds yet"
        hint="A mandate is listed when its first payout is too small for the law firm to keep its fee back."
      />
    );
  const year = chosen ?? list.data.years[0].year;
  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-gray-600">
        From these first payouts the law firm kept no fee back; it is settled
        once a year. Each mandate counts once, in the year of its first payout,
        whatever is paid out later.
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Year">
        {list.data.years.map((y) => (
          <Button
            key={y.year}
            size="sm"
            aria-pressed={y.year === year}
            className={y.year === year ? 'ring-2 ring-brand-dark' : ''}
            onClick={() => setChosen(y.year)}
          >
            {y.year}
          </Button>
        ))}
      </div>
      <Year key={year} year={year} data={list.data} />
    </div>
  );
}

function Year({ year, data }: { year: number; data: SmallRefunds }) {
  const qc = useQueryClient();
  const sums = data.years.find((y) => y.year === year)!;
  const rows = data.mandates.filter((m) => m.year === year);
  const open = rows.flatMap((m) =>
    m.state === 'open' && m.claimId ? [m.claimId] : []
  );
  const [left, setLeft] = useState<string[]>([]);
  const [reference, setReference] = useState('');
  const selected = open.filter((id) => !left.includes(id));
  const settle = useMutation({
    mutationFn: () =>
      settleSmallRefunds({
        year,
        claimIds: selected,
        reference: reference.trim(),
      }),
    onSuccess: () => setReference(''),
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  const file = useMutation({
    mutationFn: (state?: 'open') => downloadSmallRefunds(year, state),
  });
  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-900">
        To be settled: {mandates(sums.open.mandates)}, {eur(sums.open.total)}.
        Settled: {mandates(sums.settled.mandates)}, {eur(sums.settled.total)}.
        {sums.listed.mandates > 0 &&
          ` CompanyPension, not settled here: ${sums.listed.mandates} small ${sums.listed.mandates === 1 ? 'payout' : 'payouts'}, ${eur(sums.listed.total)}.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={file.isPending}
          onClick={() => file.mutate('open')}
        >
          Export what is to be settled
        </Button>
        <Button
          size="sm"
          disabled={file.isPending}
          onClick={() => file.mutate(undefined)}
        >
          Export all of {year}
        </Button>
      </div>
      {file.isError && (
        <ErrorText error={file.error} fallback="Could not export" />
      )}
      <Table minWidth={860}>
        <TableHead>
          <Th>Settle</Th>
          <Th>Case</Th>
          <Th>First payout</Th>
          <Th align="right">Received</Th>
          <Th align="right">Our fee</Th>
          <Th align="right">Owed to the firm</Th>
          <Th>State</Th>
        </TableHead>
        <TableBody>
          {rows.map((m, i) => (
            <tr key={`${m.claimId}-${i}`} className="align-top">
              <Td>
                {m.state === 'open' && m.claimId && (
                  <input
                    type="checkbox"
                    aria-label={`Settle ${m.name || 'this case'}`}
                    checked={!left.includes(m.claimId)}
                    onChange={(e) => {
                      const id = m.claimId!;
                      const keep = e.target.checked;
                      setLeft((ids) =>
                        keep ? ids.filter((x) => x !== id) : [...ids, id]
                      );
                    }}
                  />
                )}
              </Td>
              <Td nowrap={false}>
                {m.claimId ? (
                  <Link
                    href={`/claims/${m.claimId}`}
                    className="text-brand-dark hover:underline"
                  >
                    {m.name || 'Unnamed case'}
                  </Link>
                ) : (
                  'Deleted case'
                )}
                {m.service && (
                  <span className="block text-xs text-gray-500">
                    {m.service}
                  </span>
                )}
              </Td>
              <Td>{day(m.valueDate)}</Td>
              <Td align="right">{eur(m.amountReceived)}</Td>
              <Td align="right">{eur(m.fee)}</Td>
              <Td align="right">
                {m.state === 'retained' ? '—' : eur(m.owed)}
              </Td>
              <Td nowrap={false}>
                <SettlementState row={m} />
              </Td>
            </tr>
          ))}
        </TableBody>
      </Table>
      {open.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            settle.mutate();
          }}
        >
          <Field label="Invoice of the law firm" htmlFor={`invoice-${year}`}>
            <input
              id={`invoice-${year}`}
              required
              maxLength={100}
              className={inputClass}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Invoice number"
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={!selected.length || !reference.trim() || settle.isPending}
          >
            {settle.isPending
              ? 'Saving…'
              : `Mark ${mandates(selected.length)} as settled`}
          </Button>
        </form>
      )}
      {settle.data && (
        <p role="status" className="text-sm text-gray-800">
          {mandates(settle.data.settled)} settled, {eur(settle.data.total)}.
          {settle.data.already > 0 &&
            ` ${mandates(settle.data.already)} had been settled before.`}
        </p>
      )}
      {settle.isError && (
        <ErrorText error={settle.error} fallback="Could not save" />
      )}
    </div>
  );
}

function SettlementState({ row }: { row: SmallRefund }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [reason, setReason] = useState('');
  const reopen = useMutation({
    mutationFn: (claimId: string) => reopenSmallRefund(claimId, reason.trim()),
    onSuccess: () => {
      setEdit(false);
      setReason('');
      qc.invalidateQueries({ queryKey: [FUNDS_KEY] });
    },
  });
  if (row.state === 'open') return <>To be settled</>;
  if (row.state === 'listed') return <>Listed only (CompanyPension)</>;
  if (row.state === 'retained')
    return <>Not owed: a later payout kept the fee back</>;
  const { claimId } = row;
  return (
    <div className="space-y-1">
      <p>
        Settled {formatDate(row.settledAt)}, invoice {row.reference}
      </p>
      {claimId && !edit && (
        <button
          type="button"
          onClick={() => setEdit(true)}
          className="text-xs text-gray-500 hover:underline"
        >
          Marked by mistake
        </button>
      )}
      {claimId && edit && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            reopen.mutate(claimId);
          }}
        >
          <input
            aria-label="Reason"
            required
            minLength={3}
            className={inputClass}
            placeholder="Reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={reopen.isPending}>
            Reopen
          </Button>
        </form>
      )}
      {reopen.isError && (
        <ErrorText error={reopen.error} fallback="Could not reopen" />
      )}
    </div>
  );
}
