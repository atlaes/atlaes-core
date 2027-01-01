'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { SAVE_FAILED, portalError } from '@/lib/portal/errors';
import { euro, fmtDate } from '@/lib/portal/format';
import { DEBIT_SAVED, parseEuro } from '@/lib/portal/transfers';
import { addDebit, removeDebit, type QueueView } from './api';
import { cx, fieldClass, linkClass, outlineClass, primaryClass } from './bits';

/**
 * The day's limit and what the recorded transfers leave of it. Never the
 * balance of the account.
 */
export function CapacityStrip({
  view,
  onSaved,
  onCorrectDay,
}: {
  view: QueueView;
  onSaved: (message: string) => void;
  onCorrectDay: (day: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const figures: [string, number, boolean?][] = [
    ['Tageslimit', view.dailyLimitEur],
    ['Heute erfasst', view.recordedTodayEur],
    ['Verbleibendes Tageslimit', view.remainingTodayEur, true],
    ['Nach allen heutigen Überweisungen', view.afterTodayEur],
  ];
  return (
    <section
      aria-label="Tageslimit"
      className="rounded-2xl border border-[#e1e5ee] bg-white px-5 py-4"
    >
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
        <dl className="grid flex-1 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          {figures.map(([label, value, strong], i) => (
            <div
              key={label}
              className={cx(
                'flex flex-col gap-1 sm:px-4',
                i > 0 && 'lg:border-l lg:border-[#e1e5ee]'
              )}
            >
              <dt className="text-[13px] leading-[1.4] text-[#4b4f58]">
                {label}
              </dt>
              <dd
                className={cx(
                  'text-[20px] font-bold leading-[1.2] tabular-nums',
                  strong ? 'text-[#002691]' : 'text-[#181818]'
                )}
              >
                {euro(value)}
              </dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          aria-expanded={adding}
          onClick={() => setAdding((x) => !x)}
          className={cx(outlineClass, 'self-start xl:self-center')}
        >
          <span aria-hidden>+ </span>Weitere Belastung erfassen
        </button>
      </div>
      {adding && (
        <DebitForm
          today={view.today}
          onClose={() => setAdding(false)}
          onSaved={onSaved}
        />
      )}
      {view.debits.length > 0 && <Debits view={view} />}
      {view.overruns.map((o) => (
        <div
          key={o.date}
          role="alert"
          className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[#fde4e2] px-4 py-3 text-[13px] leading-[1.4] text-[#8a1c13]"
        >
          <span>
            Für den {fmtDate(o.date)} sind {euro(o.totalEur)} erfasst. Das liegt
            über dem Tageslimit von {euro(view.dailyLimitEur)}. Bitte prüfen Sie
            die Ausführungsdaten.
          </span>
          <button
            type="button"
            className={linkClass}
            onClick={() => onCorrectDay(o.date)}
          >
            Einträge prüfen
          </button>
        </div>
      ))}
    </section>
  );
}

function DebitForm({
  today,
  onClose,
  onSaved,
}: {
  today: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const qc = useQueryClient();
  // One id per entry: saving it again after an unclear answer adds nothing.
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const add = useMutation({
    mutationFn: () =>
      addDebit({
        id,
        amount: parseEuro(amount)!,
        paidOn: date,
        note: note.trim() || null,
      }),
    onSuccess: () => {
      onClose();
      onSaved(DEBIT_SAVED);
      qc.invalidateQueries({ queryKey: ['payout-queue'] });
    },
  });
  const label = 'flex flex-col gap-1 text-[13px] font-semibold text-[#181818]';
  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3 border-t border-[#e1e5ee] pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <label className={label}>
        Betrag
        <input
          autoFocus
          className={cx(fieldClass, 'w-[140px]')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <label className={label}>
        Ausführungsdatum
        <DateInput
          className={cx(fieldClass, 'w-[140px]')}
          value={date}
          onChange={setDate}
        />
      </label>
      <label className={cx(label, 'min-w-[180px] flex-1')}>
        Vermerk
        <input
          className={cx(fieldClass, 'w-full')}
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <button type="button" className={outlineClass} onClick={onClose}>
        Abbrechen
      </button>
      <button
        type="submit"
        className={primaryClass}
        disabled={!date || !parseEuro(amount) || add.isPending}
      >
        {add.isPending ? 'Wird gespeichert …' : 'Belastung speichern'}
      </button>
      {add.isError && (
        <p role="alert" className="w-full text-[13px] text-[#b42318]">
          {portalError(add.error, SAVE_FAILED)}
        </p>
      )}
    </form>
  );
}

function Debits({ view }: { view: QueueView }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: removeDebit,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payout-queue'] }),
  });
  return (
    <ul className="mt-4 space-y-1 border-t border-[#e1e5ee] pt-3 text-[13px] leading-[1.4] text-[#4b4f58]">
      {view.debits.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-3">
          <span className="min-w-0 break-words">
            Weitere Belastung am {fmtDate(d.paidOn)}: {euro(d.amount)}
            {d.note ? ` · ${d.note}` : ''}
          </span>
          <button
            type="button"
            className={linkClass}
            disabled={remove.isPending}
            onClick={() => remove.mutate(d.id)}
          >
            Entfernen
          </button>
        </li>
      ))}
      {remove.isError && (
        <li role="alert" className="text-[#b42318]">
          {portalError(remove.error, SAVE_FAILED)}
        </li>
      )}
    </ul>
  );
}
