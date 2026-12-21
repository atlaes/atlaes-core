'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  apiError,
  money,
  splitLine,
  type QueueLine,
  type QueueView,
  type TransferPart,
} from './api';
import { parseEuro } from './DailyCapacity';

const field =
  'h-9 rounded-md border border-[#c6c6c6] bg-white px-2 text-[13px] text-[#181818] focus:border-[#002691] focus:outline-none';

/**
 * A payout over the daily limit goes out as two transfers on separate
 * banking days under the same signed instruction (spec v1.5). The second
 * amount is always the exact remainder.
 */
export function SplitTransfer({
  line,
  parts,
  view,
  onClose,
}: {
  line: QueueLine;
  parts: TransferPart[];
  view: QueueView;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const total = Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const [first, setFirst] = useState(money(parts[0].amount));
  const [dates, setDates] = useState([parts[0].date, parts[1].date]);
  const one = parseEuro(first);
  const two = one === null ? null : Math.round((total - one) * 100) / 100;
  const limit = view.dailyLimitEur;
  const problem =
    one === null || two === null
      ? 'Enter the first amount.'
      : two <= 0
        ? `The first transfer must be less than €${money(total)}.`
        : one > limit || two > limit
          ? `Each transfer can be at most €${money(limit)}.`
          : !dates[0] || !dates[1] || dates[1] <= dates[0]
            ? 'The second transfer needs a later day.'
            : null;
  const m = useMutation({
    mutationFn: () =>
      splitLine(line.id, [
        { amount: one!, date: dates[0] },
        { amount: two!, date: dates[1] },
      ]),
    onSuccess: () => {
      onClose();
      qc.invalidateQueries({ queryKey: ['payout-queue'] });
    },
  });
  const row = (n: 0 | 1) => (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-[78px] font-semibold">Part {n + 1} of 2</span>
      {n === 0 ? (
        <input
          className={`${field} w-[130px] text-right tabular-nums`}
          aria-label="Amount of part 1 in euros"
          inputMode="decimal"
          value={first}
          onChange={(e) => setFirst(e.target.value)}
        />
      ) : (
        <span className="w-[130px] pr-2 text-right font-semibold tabular-nums">
          {two !== null && two > 0 ? money(two) : '—'}
        </span>
      )}
      <input
        className={field}
        type="date"
        aria-label={`Day of part ${n + 1}`}
        value={dates[n]}
        min={view.today}
        onChange={(e) =>
          setDates(
            n === 0 ? [e.target.value, dates[1]] : [dates[0], e.target.value]
          )
        }
      />
    </div>
  );
  return (
    <form
      className="flex flex-col gap-3 border-t border-[#e6e6e6] bg-[#f6f8fc] px-4 py-4 text-[13px] leading-[1.4] text-[#181818]"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <p>
        €{money(total)} is over the daily limit. Send it as two transfers on
        different working days. The client’s signed instruction covers both.
      </p>
      {row(0)}
      {row(1)}
      {(problem || m.isError) && (
        <p role="alert" className="text-[12px] text-[#b42318]">
          {problem ?? apiError(m.error, 'Could not save')}
        </p>
      )}
      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={!!problem || m.isPending}
          className="h-9 rounded-full bg-[#002691] px-4 text-[13px] font-bold text-white hover:bg-[#001d70] disabled:bg-[#c6c6c6]"
        >
          {m.isPending ? 'Saving…' : 'Confirm two transfers'}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="text-[13px] font-semibold text-[#002691] hover:underline"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
