'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { ReloadButton } from '@/components/portal/reload-button';
import { needsReload, transferSaveError } from '@/lib/portal/errors';
import { euro } from '@/lib/portal/format';
import { transferHelp, transferLabel } from '@/lib/portal/labels';
import {
  ACCOUNT_NEW_CHECK,
  ACCOUNT_NEW_CONFIRM,
  dateProblem,
  maskedAccount,
  methodText,
  savedText,
  signatureFor,
} from '@/lib/portal/transfers';
import { markLinePaid, type QueueLine, type QueueRelease } from './api';
import { Modal, cx, fieldClass, outlineClass, primaryClass } from './bits';

export const mandate = (r: {
  clientName: string;
  aktenzeichen: string | null;
}): string =>
  [r.clientName, r.aktenzeichen && `AZ ${r.aktenzeichen}`]
    .filter(Boolean)
    .join(' · ');

/**
 * "Überweisung erfassen": records a transfer already made at the bank;
 * nothing here starts a payment. The dialog keeps the values it was opened
 * with, and the server compares them with the current ones.
 */
export function RecordTransfer({
  release,
  line,
  today,
  onClose,
  onSaved,
}: {
  release: QueueRelease;
  line: QueueLine;
  today: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['payout-queue'] });
  const [date, setDate] = useState(today);
  const [confirmed, setConfirmed] = useState(false);
  const unconfirmed = line.accountChanged && !confirmed;
  const m = useMutation({
    mutationFn: () =>
      markLinePaid(line, release.instructionVersion, date, confirmed),
    retry: false,
    onSuccess: (result) => {
      onClose();
      onSaved(savedText(result));
      refresh();
    },
    // Someone else may have recorded or changed something meanwhile.
    onError: refresh,
  });
  const failed = m.isError ? transferSaveError(m.error) : null;
  // Changed, or nobody knows whether it was saved: look at the list first.
  const reload = needsReload(failed);
  const problem = dateProblem(date, today, signatureFor(line, release));
  const message = reload ? failed : (problem ?? failed);
  const rows: [string, string][] = [
    ['Empfänger', line.recipient],
    [
      'Konto',
      // A new account is compared in full.
      [
        line.bank,
        line.accountChanged ? line.account : maskedAccount(line.account),
      ]
        .filter(Boolean)
        .join(' '),
    ],
    ['Zahlungsart', methodText(line)],
    ['Verwendungszweck', line.reference],
  ];
  return (
    <Modal
      title="Überweisung erfassen"
      subline={`${mandate(release)} · ${transferLabel(line)}`}
      onClose={onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !unconfirmed && !reload && !m.isPending) m.mutate();
        }}
      >
        <dl className="mt-4 space-y-2.5 rounded-xl bg-[#f5f6f8] p-4 text-[14px] leading-[1.4]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-6">
              <dt className="shrink-0 text-[#4b4f58]">{k}</dt>
              <dd className="min-w-0 break-words text-right font-semibold">
                {v}
              </dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-6 border-t border-[#d9dce3] pt-3">
            <dt className="text-[#4b4f58]">Betrag</dt>
            <dd className="text-[22px] font-bold tabular-nums">
              {euro(line.amount)}
            </dd>
          </div>
        </dl>
        {line.accountChanged && (
          <div className="mt-4 rounded-lg bg-[#fbefc7] px-3 py-2.5 text-[13px] leading-[1.45] text-[#6b4d00]">
            <p>{ACCOUNT_NEW_CHECK}</p>
            <label className="mt-2 flex items-start gap-2 font-semibold">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {ACCOUNT_NEW_CONFIRM}
            </label>
          </div>
        )}
        <label
          className="mt-4 block text-[14px] font-semibold"
          htmlFor="transfer-date"
        >
          Ausführungsdatum
        </label>
        <DateInput
          id="transfer-date"
          value={date}
          aria-invalid={!!problem}
          onChange={(iso) => {
            setDate(iso);
            if (!reload) m.reset();
          }}
          className={cx(fieldClass, 'mt-1 w-full')}
        />
        <p className="mt-2 text-[13px] leading-[1.45] text-[#4b4f58]">
          {transferHelp(line, release.clientName)}
        </p>
        {message && (
          <p
            role="alert"
            className="mt-3 text-[13px] leading-[1.45] text-[#b42318]"
          >
            {message}
          </p>
        )}
        <ReloadButton
          message={message}
          onReload={() => {
            onClose();
            refresh();
          }}
        />
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <button type="button" className={outlineClass} onClick={onClose}>
            Abbrechen
          </button>
          <button
            type="submit"
            className={primaryClass}
            disabled={!!problem || unconfirmed || reload || m.isPending}
          >
            {m.isPending ? 'Wird gespeichert …' : 'Als überwiesen speichern'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
