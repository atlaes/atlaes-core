'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  FUNDS_KEY,
  getLayoutBookings,
  getLayouts,
  withdrawLayout,
  type ColumnMap,
  type ColumnMeaning,
  type SavedLayout,
} from '@/lib/funds-received-api';
import { layoutText } from '@/lib/funds-received-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { BookingList } from './UndoForm';

/** Managers: what staff confirmed about the columns, per firm and layout. */
export function SavedLayouts({
  onOpenFile,
}: {
  onOpenFile: (importId: string) => void;
}) {
  const can = useCan();
  const allowed = can('money.reassign');
  const [open, setOpen] = useState(false);
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'layouts'],
    queryFn: getLayouts,
    enabled: allowed && open,
  });
  if (!allowed) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full px-4 py-3 text-left"
      >
        <span className="block text-sm font-semibold text-gray-900">
          Saved answers about columns
        </span>
        <span className="mt-0.5 block text-xs text-gray-500">
          New files with the same columns are read and booked with them.
        </span>
      </button>
      {open && (
        <div className="divide-y divide-gray-100 border-t border-gray-100">
          {list.isLoading && <Spinner />}
          {list.isError && (
            <div className="p-4">
              <ErrorText
                error={list.error}
                fallback="Could not load the saved answers"
              />
            </div>
          )}
          {list.data?.length === 0 && (
            <p className="p-4 text-sm text-gray-600">
              Nobody has confirmed the columns of a file yet.
            </p>
          )}
          {list.data?.map((l) => (
            <Layout key={l.id} layout={l} onOpenFile={onOpenFile} />
          ))}
        </div>
      )}
    </section>
  );
}

function Layout({
  layout: l,
  onOpenFile,
}: {
  layout: SavedLayout;
  onOpenFile: (importId: string) => void;
}) {
  const [show, setShow] = useState(false);
  const [edit, setEdit] = useState(false);
  const bookings = useQuery({
    queryKey: [FUNDS_KEY, 'layout-bookings', l.id],
    queryFn: () => getLayoutBookings(l.id),
    enabled: show,
  });
  return (
    <div className="space-y-2 p-4 text-sm text-gray-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="break-words font-medium text-gray-900">
          {l.firm.name}: {l.headers.join(' | ')}
        </p>
        <StatusDot tone={l.withdrawn ? 'neutral' : 'good'}>
          {l.withdrawn ? 'Withdrawn' : 'In use'}
        </StatusDot>
      </div>
      {layoutText(l.columnMap).map((text) => (
        <p key={text}>{text}</p>
      ))}
      <p className="text-xs text-gray-500">
        Confirmed {formatDate(l.confirmedAt, true)}
        {l.confirmedBy && ` by ${l.confirmedBy}`} · {l.files}{' '}
        {l.files === 1 ? 'file' : 'files'}, {l.bookings}{' '}
        {l.bookings === 1 ? 'booking' : 'bookings'}
      </p>
      {l.withdrawn && (
        <p className="text-xs text-gray-500">
          Withdrawn {formatDate(l.withdrawn.at, true)}
          {l.withdrawn.by && ` by ${l.withdrawn.by}`}: {l.withdrawn.reason}
          {l.withdrawn.correction &&
            ` Corrected to: ${layoutText(l.withdrawn.correction).join(' ')}`}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {l.bookings > 0 && (
          <Button size="sm" onClick={() => setShow((s) => !s)}>
            {show ? 'Hide the bookings' : 'Show the bookings'}
          </Button>
        )}
        {!l.withdrawn && !edit && (
          <Button size="sm" onClick={() => setEdit(true)}>
            Correct or withdraw
          </Button>
        )}
      </div>
      {edit && !l.withdrawn && (
        <WithdrawForm
          layout={l}
          onDone={(done) => {
            setEdit(false);
            // The bookings made with it are what to check next.
            if (done) setShow(true);
          }}
        />
      )}
      {show && bookings.isLoading && <Spinner />}
      {show && bookings.isError && (
        <ErrorText
          error={bookings.error}
          fallback="Could not load the bookings"
        />
      )}
      {show && bookings.data && (
        <BookingList
          title="Booked with this answer"
          bookings={bookings.data}
          onOpenFile={onOpenFile}
        />
      )}
    </div>
  );
}

const COLUMNS = [
  { key: 'valueDate', label: 'Value date' },
  { key: 'amount', label: 'Amount' },
  { key: 'reference', label: 'Payment reference' },
  { key: 'payer', label: 'Payer (optional)' },
] as const;

function WithdrawForm({
  layout: l,
  onDone,
}: {
  layout: SavedLayout;
  onDone: (withdrawn: boolean) => void;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [correct, setCorrect] = useState(false);
  const [map, setMap] = useState<ColumnMap>(l.columnMap);
  const run = useMutation({
    mutationFn: () =>
      withdrawLayout(l.id, {
        reason: reason.trim(),
        correction: correct ? { ...map, payer: map.payer || null } : undefined,
      }),
    onSuccess: () => onDone(true),
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        run.mutate();
      }}
    >
      <p>
        The next file with these columns waits until staff confirm it again.
        Money already booked stays booked; you see the list afterwards.
      </p>
      <Field label="Reason" htmlFor={`withdraw-${l.id}`}>
        <input
          id={`withdraw-${l.id}`}
          required
          minLength={3}
          maxLength={500}
          className={inputClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={correct}
          onChange={(e) => setCorrect(e.target.checked)}
        />
        Say what is right (suggested to staff for the next file)
      </label>
      {correct && (
        <div className="grid gap-3 sm:grid-cols-2">
          {COLUMNS.map((c) => (
            <Field key={c.key} label={c.label} htmlFor={`fix-${c.key}-${l.id}`}>
              <select
                id={`fix-${c.key}-${l.id}`}
                required={c.key !== 'payer'}
                className={inputClass}
                value={map[c.key] ?? ''}
                onChange={(e) =>
                  setMap((m) => ({ ...m, [c.key]: e.target.value }))
                }
              >
                {c.key === 'payer' && <option value="">None</option>}
                {l.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </Field>
          ))}
          <Field label="Outgoing payments" htmlFor={`fix-signed-${l.id}`}>
            <select
              id={`fix-signed-${l.id}`}
              className={inputClass}
              value={
                map.amountSigned === undefined ? '' : String(map.amountSigned)
              }
              onChange={(e) =>
                setMap((m) => ({
                  ...m,
                  amountSigned: e.target.value
                    ? e.target.value === 'true'
                    : undefined,
                }))
              }
            >
              <option value="">Staff are asked again if needed</option>
              <option value="true">Have a minus</option>
              <option value="false">Are not shown: every row waits</option>
            </select>
          </Field>
          <Field label="Incoming payments are in" htmlFor={`fix-in-${l.id}`}>
            <select
              id={`fix-in-${l.id}`}
              className={inputClass}
              value={map.incomingColumn ?? ''}
              onChange={(e) =>
                setMap((m) => ({
                  ...m,
                  incomingColumn: e.target.value || undefined,
                }))
              }
            >
              <option value="">The amount column</option>
              {l.headers.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </Field>
          {Object.entries(map.meanings ?? {}).map(([header, meaning]) => (
            <Field
              key={header}
              label={`Column "${header}"`}
              htmlFor={`fix-meaning-${header}-${l.id}`}
            >
              <select
                id={`fix-meaning-${header}-${l.id}`}
                className={inputClass}
                value={meaning}
                onChange={(e) =>
                  setMap((m) => ({
                    ...m,
                    meanings: {
                      ...m.meanings,
                      [header]: e.target.value as ColumnMeaning,
                    },
                  }))
                }
              >
                <option value="marks">
                  Whether the payment came in or went out
                </option>
                <option value="none">Nothing about the direction</option>
              </select>
            </Field>
          ))}
        </div>
      )}
      <div className="flex gap-3">
        <Button type="submit" size="sm" disabled={run.isPending}>
          {run.isPending ? 'Withdrawing…' : 'Withdraw the saved answer'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => onDone(false)}
        >
          Cancel
        </Button>
      </div>
      {run.isError && (
        <ErrorText error={run.error} fallback="Could not withdraw the answer" />
      )}
    </form>
  );
}
