'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { SAVE_FAILED, portalError } from '@/lib/portal/errors';
import { ReloadButton } from '@/components/portal/reload-button';
import { amountDe, euro } from '@/lib/portal/format';
import { parseEuro } from '@/lib/portal/transfers';
import {
  splitLine,
  type QueueLine,
  type QueueView,
  type TransferPart,
} from './api';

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
  view: Pick<QueueView, 'today' | 'dailyLimitEur'>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const total = Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const [first, setFirst] = useState(amountDe(parts[0].amount));
  const [dates, setDates] = useState([parts[0].date, parts[1].date]);
  const one = parseEuro(first);
  const two = one === null ? null : Math.round((total - one) * 100) / 100;
  const limit = view.dailyLimitEur;
  const problem =
    one === null || two === null
      ? 'Bitte geben Sie den ersten Betrag ein.'
      : two <= 0
        ? `Die erste Überweisung muss unter ${euro(total)} liegen.`
        : one > limit || two > limit
          ? `Jede Überweisung darf höchstens ${euro(limit)} betragen.`
          : !dates[0] || !dates[1] || dates[0] < view.today
            ? 'Bitte geben Sie ein gültiges Ausführungsdatum ein.'
            : dates[1] <= dates[0]
              ? 'Die zweite Überweisung braucht einen späteren Tag.'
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
      <span className="w-[150px] font-semibold">Teilzahlung {n + 1} von 2</span>
      {n === 0 ? (
        <input
          className={`${field} w-[130px] text-right tabular-nums`}
          aria-label="Betrag der Teilzahlung 1 in Euro"
          inputMode="decimal"
          value={first}
          onChange={(e) => setFirst(e.target.value)}
        />
      ) : (
        <span className="w-[130px] pr-2 text-right font-semibold tabular-nums">
          {two !== null && two > 0 ? euro(two) : '—'}
        </span>
      )}
      <DateInput
        className={`${field} w-[110px]`}
        aria-label={`Ausführungsdatum der Teilzahlung ${n + 1}`}
        value={dates[n]}
        onChange={(iso) =>
          setDates(n === 0 ? [iso, dates[1]] : [dates[0], iso])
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
        {euro(total)} liegen über dem Tageslimit. Bitte führen Sie zwei
        Überweisungen an verschiedenen Bankarbeitstagen aus. Die
        Zahlungsanweisung gilt für beide.
      </p>
      {row(0)}
      {row(1)}
      {(problem || m.isError) && (
        <p role="alert" className="text-[12px] text-[#b42318]">
          {problem ?? portalError(m.error, SAVE_FAILED)}
        </p>
      )}
      {!problem && m.isError && (
        <ReloadButton
          message={portalError(m.error, SAVE_FAILED)}
          onReload={() => {
            onClose();
            qc.invalidateQueries({ queryKey: ['payout-queue'] });
          }}
        />
      )}
      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={!!problem || m.isPending}
          className="h-9 rounded-full bg-[#002691] px-4 text-[13px] font-bold text-white hover:bg-[#001d70] disabled:bg-[#c6c6c6]"
        >
          {m.isPending ? 'Wird gespeichert …' : 'Zwei Überweisungen bestätigen'}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="text-[13px] font-semibold text-[#002691] hover:underline"
        >
          Abbrechen
        </button>
      </div>
    </form>
  );
}
