'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { SAVE_FAILED, portalError } from '@/lib/portal/errors';
import { euro, fmtDate } from '@/lib/portal/format';
import { transferLabel } from '@/lib/portal/labels';
import {
  addDebit,
  correctLine,
  removeDebit,
  type QueueView,
  type RecentTransfer,
} from './api';

const field =
  'h-9 rounded-md border border-[#c6c6c6] px-2 text-[13px] text-[#181818] focus:border-[#002691] focus:outline-none';
const primary =
  'h-9 rounded-full bg-[#002691] px-4 text-[13px] font-bold text-white hover:bg-[#001d70] disabled:bg-[#c6c6c6]';
const link = 'text-[13px] font-semibold text-[#002691] hover:underline';

/** "1.234,56" and "1,234.56" both work. */
export function parseEuro(v: string): number | null {
  const t = v.replace(/[€\s]/g, '');
  if (!t) return null;
  const comma = t.lastIndexOf(',');
  const dot = t.lastIndexOf('.');
  const normal =
    comma > dot
      ? t.replace(/\./g, '').replace(',', '.')
      : // "50.000" is fifty thousand in Germany, not fifty.
        comma < 0 && /^\d{1,3}(\.\d{3})+$/.test(t)
        ? t.replace(/\./g, '')
        : t.replace(/,/g, '');
  const n = Number(normal);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Transfer capacity of the day (spec v1.5): what can still be sent, from
 * the payments recorded here. Never the balance of the escrow account.
 */
export function DailyCapacity({ view }: { view: QueueView }) {
  const { paidTodayEur: paid, dailyLimitEur: limit } = view;
  const pct = limit > 0 ? (paid / limit) * 100 : 0;
  const nextLeft = Math.max(0, view.nextDay.freeEur - view.nextDay.plannedEur);
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="grid w-full gap-5 md:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-2xl border border-[#c6c6c6] bg-white px-6 py-5">
          <p className="text-[13px] leading-[1.4] text-[#6b6b6b]">
            {fmtDate(view.today)} · Verbleibendes Tageslimit
          </p>
          <p className="text-[30px] font-extrabold leading-[1.15] tracking-[-0.01em] text-[#002691]">
            {euro(view.remainingTodayEur)}
          </p>
          <p className="text-[14px] leading-[1.4] text-[#4b4f58]">
            Heute erfasst · {euro(paid)} · Tageslimit {euro(limit)}
          </p>
          <div className="h-2 w-full overflow-hidden rounded-[4px] bg-[#d7e4f6]">
            <div
              className={`h-full ${paid > limit ? 'bg-[#b42318]' : 'bg-[#002691]'}`}
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          </div>
          <p className="text-[12px] leading-[1.4] text-[#6b6b6b]">
            Berechnet aus den hier erfassten Überweisungen, nicht aus dem
            Kontostand.
          </p>
        </div>
        <div className="flex flex-col gap-2 rounded-2xl border border-[#c6c6c6] bg-white px-6 py-5">
          <p className="text-[13px] leading-[1.4] text-[#6b6b6b]">
            Nächster Bankarbeitstag · {fmtDate(view.nextDay.date)}
          </p>
          <p className="text-[30px] font-extrabold leading-[1.15] tracking-[-0.01em] text-[#181818]">
            {euro(view.nextDay.freeEur)}
          </p>
          <p className="text-[14px] leading-[1.4] text-[#4b4f58]">
            {view.nextDay.plannedEur > 0
              ? `${euro(view.nextDay.plannedEur)} geplant · danach verbleiben ${euro(nextLeft)}`
              : 'Keine weiteren Überweisungen geplant'}
          </p>
          <OtherDebits view={view} />
        </div>
      </div>
      {view.overruns.map((o) => (
        <p
          key={o.date}
          role="alert"
          className="rounded-xl bg-[#fde4e2] px-4 py-3 text-[13px] leading-[1.4] text-[#8a1c13]"
        >
          Für den {fmtDate(o.date)} sind {euro(o.totalEur)} erfasst. Das liegt
          über dem Tageslimit von {euro(limit)}. Bitte prüfen Sie unten die
          Ausführungsdaten.
        </p>
      ))}
    </div>
  );
}

/** Other debits on the account that count towards the same limit. */
function OtherDebits({ view }: { view: QueueView }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(view.today);
  const [note, setNote] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['payout-queue'] });
  const add = useMutation({
    mutationFn: () =>
      addDebit({
        amount: parseEuro(amount)!,
        paidOn: date,
        note: note.trim() || null,
      }),
    onSuccess: () => {
      setOpen(false);
      setAmount('');
      setNote('');
      refresh();
    },
  });
  const remove = useMutation({ mutationFn: removeDebit, onSuccess: refresh });
  const error = add.error ?? remove.error;
  return (
    <div className="mt-1 space-y-2 border-t border-[#e6e6e6] pt-3">
      {view.debits.map((d) => (
        <p
          key={d.id}
          className="flex flex-wrap items-center gap-x-3 text-[13px] leading-[1.4] text-[#4b4f58]"
        >
          <span>
            Weitere Belastung am {fmtDate(d.paidOn)}: {euro(d.amount)}
            {d.note ? ` · ${d.note}` : ''}
          </span>
          <button
            type="button"
            className={link}
            disabled={remove.isPending}
            onClick={() => remove.mutate(d.id)}
          >
            Entfernen
          </button>
        </p>
      ))}
      {open ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] text-[#4b4f58]">
            Betrag (€)
            <input
              className={`${field} w-[110px]`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-[#4b4f58]">
            Ausführungsdatum
            <DateInput
              className={`${field} w-[110px]`}
              value={date}
              onChange={setDate}
            />
          </label>
          <label className="flex min-w-[120px] flex-1 flex-col gap-1 text-[12px] text-[#4b4f58]">
            Vermerk (optional)
            <input
              className={field}
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className={primary}
            disabled={!date || !parseEuro(amount) || add.isPending}
          >
            {add.isPending ? 'Wird gespeichert …' : 'Belastung speichern'}
          </button>
          <button type="button" className={link} onClick={() => setOpen(false)}>
            Abbrechen
          </button>
        </form>
      ) : (
        <button type="button" className={link} onClick={() => setOpen(true)}>
          Weitere Belastung erfassen
        </button>
      )}
      {error ? (
        <p role="alert" className="text-[12px] text-[#b42318]">
          {portalError(error, SAVE_FAILED)}
        </p>
      ) : null}
    </div>
  );
}

/** Recorded transfers of the last two weeks, each open to correction. */
export function RecentTransfers({
  rows,
  today,
}: {
  rows: RecentTransfer[];
  today: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="flex w-full flex-col gap-3">
      <h2 className="text-[18px] font-bold leading-[1.3] text-[#181818]">
        In den letzten 14 Tagen erfasst
      </h2>
      <ul className="divide-y divide-[#e6e6e6] rounded-2xl border border-[#c6c6c6] bg-white">
        {rows.map((r) => (
          <li key={r.id} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] leading-[1.4] text-[#181818]">
              <span className="w-[96px] text-[#4b4f58]">
                {fmtDate(r.paidOn)}
              </span>
              <span className="min-w-[160px] flex-1 font-semibold">
                {r.clientName}
              </span>
              <span className="w-[200px] text-[#4b4f58]">
                {transferLabel(r)}
              </span>
              <span className="w-[110px] text-right font-semibold tabular-nums">
                {euro(r.amount)}
              </span>
              <button
                type="button"
                className={link}
                aria-expanded={editing === r.id}
                onClick={() => setEditing(editing === r.id ? null : r.id)}
              >
                Korrigieren
              </button>
            </div>
            {editing === r.id && (
              <Correction
                row={r}
                today={today}
                onClose={() => setEditing(null)}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Correction({
  row,
  today,
  onClose,
}: {
  row: RecentTransfer;
  today: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<'date' | 'not_sent'>('date');
  const [date, setDate] = useState(row.paidOn);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      correctLine(row.id, kind === 'date' ? date : null, reason.trim()),
    onSuccess: () => {
      onClose();
      qc.invalidateQueries({ queryKey: ['payout-queue'] });
    },
  });
  return (
    <form
      className="mt-3 flex flex-col gap-3 rounded-xl bg-[#f6f8fc] p-4 text-[13px] text-[#181818]"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <label className="flex flex-wrap items-center gap-2">
        <input
          type="radio"
          name={`fix-${row.id}`}
          checked={kind === 'date'}
          onChange={() => setKind('date')}
        />
        Das Datum ist falsch. Die Überweisung wurde ausgeführt am
        <DateInput
          className={`${field} w-[110px]`}
          aria-label="Richtiges Ausführungsdatum"
          value={date}
          disabled={kind !== 'date'}
          onChange={setDate}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name={`fix-${row.id}`}
          checked={kind === 'not_sent'}
          onChange={() => setKind('not_sent')}
        />
        Die Überweisung wurde nicht ausgeführt oder kam zurück. Sie wird wieder
        geöffnet und ATLAES wird informiert.
      </label>
      <label className="flex flex-col gap-1">
        Was ist passiert?
        <input
          className={field}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="flex items-center gap-4">
        <button
          type="submit"
          className={primary}
          disabled={
            !reason.trim() ||
            m.isPending ||
            (kind === 'date' && (!date || date > today || date === row.paidOn))
          }
        >
          {m.isPending ? 'Wird gespeichert …' : 'Korrektur speichern'}
        </button>
        <button type="button" className={link} onClick={onClose}>
          Abbrechen
        </button>
      </div>
      {m.isError && (
        <p role="alert" className="text-[12px] text-[#b42318]">
          {portalError(m.error, SAVE_FAILED)}
        </p>
      )}
    </form>
  );
}
