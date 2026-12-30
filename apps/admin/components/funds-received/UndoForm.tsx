'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  FUNDS_KEY,
  getBookings,
  undoStatement,
  type BankStatement,
  type StatementBooking,
} from '@/lib/funds-received-api';
import { day, eur, overrideText } from '@/lib/funds-received-rules';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';

/** Managers: take back everything this upload booked. */
export function UndoForm({ statement: s }: { statement: BankStatement }) {
  const can = useCan();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const booked = (s.counts.matched ?? 0) + (s.counts.assigned ?? 0) > 0;
  const allowed = can('money.reassign');
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'bookings', s.id],
    queryFn: () => getBookings(s.id),
    enabled: open && allowed && booked,
  });
  const blocked = list.data?.filter((b) => b.blocked) ?? [];
  const free = list.data?.filter((b) => !b.blocked) ?? [];
  const undo = useMutation({
    mutationFn: () =>
      undoStatement(s.id, {
        reason: reason.trim(),
        // Only what the list below says is left alone.
        leaveBlocked: blocked.length > 0,
      }),
    onSuccess: () => {
      setOpen(false);
      setReason('');
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  if (!allowed || (!booked && !undo.data)) return null;
  return (
    <div className="space-y-3 text-sm text-gray-700">
      {undo.data && (
        <div role="status">
          <p>Undone: {undo.data.undone.length}.</p>
          {undo.data.blocked.length > 0 && (
            <BookingList
              title="Not undone, handle on the case"
              bookings={undo.data.blocked}
            />
          )}
        </div>
      )}
      {booked && !open && (
        <Button size="sm" onClick={() => setOpen(true)}>
          Undo the bookings of this file
        </Button>
      )}
      {open && (
        <form
          className="space-y-3 rounded-md border border-gray-200 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            undo.mutate();
          }}
        >
          <p>
            Each booking is cancelled on its case with its invoice, and the
            payment goes back to Needs attention without a case. Payments that
            really went out are dismissed there.
          </p>
          {list.isError && (
            <ErrorText
              error={list.error}
              fallback="Could not load the bookings"
            />
          )}
          {free.length > 0 && (
            <BookingList title="Will be undone" bookings={free} />
          )}
          {blocked.length > 0 && (
            <BookingList title="Cannot be undone here" bookings={blocked} />
          )}
          <Field label="Reason" htmlFor={`undo-${s.id}`}>
            <input
              id={`undo-${s.id}`}
              required
              minLength={3}
              maxLength={500}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-3">
            <Button
              type="submit"
              size="sm"
              disabled={undo.isPending || !free.length}
            >
              {undo.isPending
                ? 'Undoing…'
                : blocked.length
                  ? `Undo the other ${free.length}`
                  : `Undo all ${free.length || ''}`.trim()}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {undo.isError && (
        <ErrorText error={undo.error} fallback="Could not undo the bookings" />
      )}
    </div>
  );
}

export function BookingList({
  title,
  bookings,
  onOpenFile,
}: {
  title: string;
  bookings: StatementBooking[];
  onOpenFile?: (importId: string) => void;
}) {
  return (
    <div>
      <p className="text-sm font-medium text-gray-800">
        {title}: {bookings.length}
      </p>
      <ul className="mt-1 space-y-0.5 text-xs text-gray-600">
        {bookings.map((b) => (
          <li key={b.lineId} className="break-words">
            <Link
              href={`/claims/${b.claimId}`}
              className="text-brand-dark hover:underline"
            >
              {b.name || 'Unnamed case'}
            </Link>{' '}
            · {eur(b.amount)} · {day(b.valueDate)}
            {onOpenFile && (
              <>
                {' · '}
                <button
                  type="button"
                  className="text-brand-dark hover:underline"
                  onClick={() => onOpenFile(b.importId)}
                >
                  {b.fileName}, line {b.lineNo}
                </button>
              </>
            )}
            {b.blocked && ` · ${b.blocked}`}
            {b.override &&
              ` · ${overrideText(b.override.reason, b.override.by)}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
