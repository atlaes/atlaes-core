'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { RetryButton } from '@/components/portal/reload-button';
import { LOAD_FAILED, SAVE_FAILED, portalError } from '@/lib/portal/errors';
import { euro, fmtDate } from '@/lib/portal/format';
import { transferLabel } from '@/lib/portal/labels';
import {
  correctLine,
  findRecorded,
  removeDebit,
  type OtherDebit,
  type RecordedTransfer,
} from './api';
import {
  Modal,
  cx,
  fieldClass,
  linkClass,
  outlineClass,
  primaryClass,
} from './bits';
import { mandate } from './RecordTransfer';

/**
 * Finds a recorded transfer to correct its date or take it back. There is
 * no list of finished transfers: the person searches, or comes from the
 * notice about a day over the limit.
 */
export function Corrections({
  day,
  today,
  onClose,
}: {
  day: string | null;
  today: string;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['recorded-transfers', day, search],
    queryFn: () => findRecorded(day ? { day } : { q: search }),
    enabled: !!day || search.length >= 3,
  });
  const found = q.data;
  return (
    <Modal
      title="Eintrag korrigieren"
      subline={day ? `Erfasst für den ${fmtDate(day)}` : undefined}
      wide
      onClose={onClose}
    >
      {!day && (
        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(text.trim());
          }}
        >
          <label className="flex min-w-[240px] flex-1 flex-col gap-1 text-[13px] font-semibold">
            Name, Aktenzeichen oder Verwendungszweck
            <input
              autoFocus
              className={cx(fieldClass, 'w-full')}
              value={text}
              maxLength={100}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className={primaryClass}
            disabled={text.trim().length < 3}
          >
            Suchen
          </button>
        </form>
      )}
      <div aria-live="polite" className="mt-4 text-[13px] leading-[1.45]">
        {q.isFetching && !found && <p>Wird geladen …</p>}
        {q.isError && (
          <div className="flex flex-col gap-2">
            <p role="alert" className="text-[#b42318]">
              {portalError(q.error, LOAD_FAILED)}
            </p>
            <RetryButton onRetry={() => q.refetch()} />
          </div>
        )}
        {found && found.transfers.length + found.debits.length === 0 && (
          <p>Keine erfasste Überweisung gefunden.</p>
        )}
        {found && (
          <ul className="divide-y divide-[#e1e5ee]">
            {found.transfers.map((t) => (
              <Recorded key={t.id} row={t} today={today} />
            ))}
            {found.debits.map((d) => (
              <RecordedDebit key={d.id} debit={d} />
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['payout-queue'] });
    qc.invalidateQueries({ queryKey: ['recorded-transfers'] });
  };
}

const row = 'flex flex-wrap items-center gap-x-5 gap-y-1';

function RecordedDebit({ debit: d }: { debit: OtherDebit }) {
  const refresh = useRefresh();
  const m = useMutation({ mutationFn: removeDebit, onSuccess: refresh });
  return (
    <li className="py-3">
      <div className={row}>
        <span className="min-w-[160px] flex-1 break-words">
          Weitere Belastung am {fmtDate(d.paidOn)}
          {d.note ? ` · ${d.note}` : ''}
        </span>
        <span className="font-semibold tabular-nums">{euro(d.amount)}</span>
        <button
          type="button"
          className={linkClass}
          disabled={m.isPending}
          onClick={() => m.mutate(d.id)}
        >
          Entfernen
        </button>
      </div>
      {m.isError && (
        <p role="alert" className="text-[#b42318]">
          {portalError(m.error, SAVE_FAILED)}
        </p>
      )}
    </li>
  );
}

function Recorded({ row: r, today }: { row: RecordedTransfer; today: string }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="py-3">
      <div className={row}>
        <span className="text-[#4b4f58]">{fmtDate(r.paidOn)}</span>
        <span className="min-w-[160px] flex-1 break-words font-semibold">
          {mandate(r)}
        </span>
        <span className="text-[#4b4f58]">{transferLabel(r)}</span>
        <span className="font-semibold tabular-nums">{euro(r.amount)}</span>
        <button
          type="button"
          className={linkClass}
          aria-expanded={editing}
          onClick={() => setEditing((x) => !x)}
        >
          Korrigieren
        </button>
      </div>
      {editing && (
        <CorrectionForm
          row={r}
          today={today}
          onClose={() => setEditing(false)}
        />
      )}
    </li>
  );
}

function CorrectionForm({
  row: r,
  today,
  onClose,
}: {
  row: RecordedTransfer;
  today: string;
  onClose: () => void;
}) {
  const refresh = useRefresh();
  const [kind, setKind] = useState<'date' | 'not_sent'>('date');
  const [date, setDate] = useState(r.paidOn);
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      correctLine(r.id, kind === 'date' ? date : null, reason.trim()),
    onSuccess: () => {
      onClose();
      refresh();
    },
  });
  return (
    <form
      className="mt-3 flex flex-col gap-3 rounded-xl bg-[#f5f6f8] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <label className="flex flex-wrap items-center gap-2">
        <input
          type="radio"
          name={`fix-${r.id}`}
          checked={kind === 'date'}
          onChange={() => setKind('date')}
        />
        Das Datum ist falsch. Die Überweisung wurde ausgeführt am
        <DateInput
          className={cx(fieldClass, 'w-[130px]')}
          aria-label="Richtiges Ausführungsdatum"
          value={date}
          disabled={kind !== 'date'}
          onChange={setDate}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name={`fix-${r.id}`}
          checked={kind === 'not_sent'}
          onChange={() => setKind('not_sent')}
        />
        Die Überweisung wurde nicht ausgeführt oder kam zurück. ATLAES wird
        informiert.
      </label>
      <label className="flex flex-col gap-1">
        Was ist passiert?
        <input
          className={fieldClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {m.isError && (
        <p role="alert" className="text-[#b42318]">
          {portalError(m.error, SAVE_FAILED)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" className={outlineClass} onClick={onClose}>
          Abbrechen
        </button>
        <button
          type="submit"
          className={primaryClass}
          disabled={
            !reason.trim() ||
            m.isPending ||
            (kind === 'date' && (!date || date > today || date === r.paidOn))
          }
        >
          {m.isPending ? 'Wird gespeichert …' : 'Korrektur speichern'}
        </button>
      </div>
    </form>
  );
}
