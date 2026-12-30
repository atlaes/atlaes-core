'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateInput } from '@/components/portal/ui';
import { ReloadButton, RetryButton } from '@/components/portal/reload-button';
import {
  DOCUMENT_UNAVAILABLE,
  LOAD_FAILED,
  portalError,
  transferSaveError,
} from '@/lib/portal/errors';
import {
  amountCopy,
  count,
  euro,
  fmtDate,
  todayBerlin,
} from '@/lib/portal/format';
import { transferHelp, transferLabel } from '@/lib/portal/labels';
import {
  INSTRUCTION_CHANGED,
  transferBlockedText,
} from '@/lib/portal/payout-hold';
import {
  downloadPayoutCsv,
  getCaseDownload,
  getPayoutQueue,
  isOverLimit,
  markLinePaid,
  type QueueCase,
  type QueueLine,
  type QueueView,
} from './api';
import { CopyCell, PageHead, SmallChip } from './bits';
import { DailyCapacity, RecentTransfers } from './DailyCapacity';
import { SplitTransfer } from './SplitTransfer';

/**
 * 06 · Payout queue (Figma 1035:5130) — replaces the gsheet "Übersicht
 * Überweisungen". One row per transfer line, grouped per case, oldest
 * signature first. Each row shows what stays free of the daily limit after
 * it (spec v1.5, 18 Dec 2026, Figma 1364:422).
 */

// Column widths from the Figma head row (gap 8, padding 16).
const GRID =
  'grid grid-cols-[112px_88px_80px_84px_70px_42px_104px_80px_96px_150px_88px_62px_130px_140px] gap-x-2 px-4';

const HEAD = [
  'Mandant/in',
  'Eingang am',
  'Eingang',
  'Kanzlei­gebühr',
  'ATLAES',
  'Summe',
  'Empfänger',
  'Betrag',
  'Limit danach',
  'IBAN / Kontonummer',
  'Bank',
  'SEPA/ SWIFT',
  'Verwendungszweck',
  'Status',
];

function LeftAfter({ line, view }: { line: QueueLine; view: QueueView }) {
  const dash = (
    <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">—</span>
  );
  if (line.status === 'paid') return dash;
  if (line.needsPlan)
    return (
      <span className="text-[12px] leading-[1.4] text-[#6b4d00]">
        Über dem Limit von zwei Tagen
      </span>
    );
  if (!line.forecast) return dash;
  const { date, leftAfter } = line.forecast;
  return (
    <div className="text-[12px] leading-[1.4] text-[#181818]">
      {date !== view.today && (
        <p className="font-semibold">
          {date === view.nextDay.date
            ? 'Nächster Bankarbeitstag'
            : fmtDate(date)}
        </p>
      )}
      <p>{euro(leftAfter)}</p>
    </div>
  );
}

/** Last four characters of the destination; the row shows the full one. */
const masked = (account: string) => {
  const raw = account.replace(/\s+/g, '');
  return raw.length >= 4 ? `•••• ${raw.slice(-4)}` : account;
};

const methodLabel = (line: QueueLine) =>
  line.route === 'B'
    ? 'SEPA · Überweisung auf das Sammelkonto'
    : line.route === 'C'
      ? 'SWIFT · EUR'
      : 'SEPA · EUR';

/**
 * Mark paid (payout handover v1.6 §2, Figma H17): the operator records the
 * transfer already made at the bank; nothing here starts a payment. The
 * final direct line to the client also saves the payment summary and
 * e-mails the client, which the helper text says.
 */
function MarkPaid({
  line,
  today,
  clientName,
  signedAt,
}: {
  line: QueueLine;
  today: string;
  clientName: string;
  signedAt: string | null;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const m = useMutation({
    mutationFn: (confirmOverrun: boolean) =>
      markLinePaid(line, date, confirmOverrun),
    onSuccess: () => {
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['payout-queue'] });
    },
    // Someone else may have recorded a transfer in the meantime.
    onError: () => qc.invalidateQueries({ queryKey: ['payout-queue'] }),
  });
  const signedOn = signedAt ? todayBerlin(new Date(signedAt)) : null;
  const dateProblem = !date
    ? 'Bitte geben Sie ein gültiges Ausführungsdatum ein.'
    : date > today
      ? 'Das Ausführungsdatum darf nicht in der Zukunft liegen.'
      : signedOn && date < signedOn
        ? `Das Ausführungsdatum darf nicht vor dem ${fmtDate(signedOn)} liegen.`
        : null;
  const rows: [string, string][] = [
    ['Mandant/in', clientName],
    ['Empfänger', line.recipient],
    ['Konto', `${line.bank ? `${line.bank} ` : ''}${masked(line.account)}`],
    ['Zahlungsart', methodLabel(line)],
    ['Verwendungszweck', line.reference],
    [
      'Betrag',
      `${euro(line.amount)}${line.parts > 1 ? ` · Teilzahlung ${line.part} von ${line.parts}` : ''}`,
    ],
  ];
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setDate(today);
          m.reset();
          setOpen(true);
        }}
        className="rounded-full bg-[#002691] px-3 py-1.5 text-center text-[12px] font-bold leading-[1.4] text-white hover:bg-[#001d70] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] focus-visible:ring-offset-1"
      >
        Als überwiesen markieren
      </button>
      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`paid-title-${line.id}`}
            className="w-full max-w-[440px] rounded-2xl bg-white p-6 text-left shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <h2
                id={`paid-title-${line.id}`}
                className="text-[18px] font-bold leading-[1.3] text-[#181818]"
              >
                Überweisung erfassen
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-[16px] text-[#4b4f58]"
                aria-label="Schließen"
              >
                ✕
              </button>
            </div>
            <dl className="mt-4 space-y-2 rounded-xl bg-[#f5f6f8] p-4 text-[13px]">
              {rows.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4">
                  <dt className="text-[#4b4f58]">{k}</dt>
                  <dd className="text-right font-semibold text-[#181818]">
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            <label
              className="mt-4 block text-[13px] font-semibold text-[#181818]"
              htmlFor={`paid-${line.id}`}
            >
              Ausführungsdatum
            </label>
            <DateInput
              id={`paid-${line.id}`}
              value={date}
              onChange={(iso) => {
                setDate(iso);
                m.reset();
              }}
              className="mt-1 h-10 w-full rounded-lg border border-[#c6c6c6] px-3 text-[14px] text-[#181818] focus:border-[#002691] focus:outline-none"
            />
            <p className="mt-2 text-[12px] leading-[1.45] text-[#4b4f58]">
              {transferHelp(line, clientName)}
            </p>
            {(dateProblem || m.isError) && (
              <p
                role="alert"
                className="mt-2 text-[12px] leading-[1.4] text-[#b42318]"
              >
                {dateProblem ?? transferSaveError(m.error)}
              </p>
            )}
            {!dateProblem && m.isError && (
              <ReloadButton
                message={transferSaveError(m.error)}
                onReload={() => {
                  setOpen(false);
                  qc.invalidateQueries({ queryKey: ['payout-queue'] });
                }}
              />
            )}
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                disabled={!!dateProblem || m.isPending}
                onClick={() => m.mutate(isOverLimit(m.error))}
                className="h-10 rounded-full bg-[#002691] px-5 text-[13px] font-bold text-white disabled:bg-[#c6c6c6]"
              >
                {m.isPending
                  ? 'Wird gespeichert …'
                  : isOverLimit(m.error)
                    ? 'Bestätigen und speichern'
                    : 'Als überwiesen speichern'}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="h-10 rounded-full bg-[#e8ecf7] px-5 text-[13px] font-semibold text-[#002691]"
              >
                Abbrechen
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function DownloadLink({
  claimId,
  releaseId,
  kind,
  children,
}: {
  claimId: string;
  releaseId: string;
  kind: 'ze' | 'bescheid';
  children: string;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <button
      type="button"
      disabled={busy}
      title={err ?? undefined}
      onClick={async () => {
        setBusy(true);
        setErr(null);
        try {
          const { url } = await getCaseDownload(claimId, releaseId, kind);
          window.open(url, '_blank', 'noopener');
        } catch (e) {
          setErr(portalError(e, DOCUMENT_UNAVAILABLE));
        } finally {
          setBusy(false);
        }
      }}
      className={`whitespace-nowrap text-[12px] font-semibold leading-[1.4] hover:underline ${
        err ? 'text-[#b42318]' : 'text-[#002691]'
      }`}
    >
      {err ? `${children} – nicht verfügbar` : children}
    </button>
  );
}

function CaseRow({ c }: { c: QueueCase }) {
  return (
    <div
      className={`flex min-h-[52px] flex-wrap items-center gap-4 border-t border-[#c6c6c6] ${c.priority ? 'bg-[#fff8e1]' : 'bg-white'} px-4 pb-1.5 pt-2.5`}
    >
      <span className="text-[13px] font-bold leading-[1.4] text-[#181818]">
        {c.clientName}
      </span>
      {c.zeSignedAt && (
        <SmallChip tone="green">ZE vom {fmtDate(c.zeSignedAt)}</SmallChip>
      )}
      {c.priority && <SmallChip tone="warn">⚑ Vorrang</SmallChip>}
      {c.clientSent > 0 && c.clientSent < c.clientAmount && (
        <SmallChip tone="blue">
          Teilweise überwiesen · {euro(c.clientSent)} von {euro(c.clientAmount)}{' '}
          · {euro(c.clientAmount - c.clientSent)} offen
        </SmallChip>
      )}
      {c.onHold && (
        <span className="rounded-md bg-[#fbefc7] px-2.5 py-1 text-[11px] font-semibold leading-[1.4] text-[#6b4d00]">
          {transferBlockedText(c.holdReason)}
        </span>
      )}
      {c.instructionChanged && !c.onHold && (
        <span className="rounded-md bg-[#fbefc7] px-2.5 py-1 text-[11px] font-semibold leading-[1.4] text-[#6b4d00]">
          {INSTRUCTION_CHANGED}
        </span>
      )}
      <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">
        {c.invoiceNumber
          ? `Rechnung ${c.invoiceNumber}`
          : 'Rechnungsnummer folgt'}
      </span>
      <span className="flex-1" />
      {c.hasZe ? (
        <DownloadLink claimId={c.claimId} releaseId={c.releaseId} kind="ze">
          Zahlungsanweisung herunterladen
        </DownloadLink>
      ) : (
        <span className="text-[12px] font-semibold leading-[1.4] text-[#8c8c8c]">
          Zahlungsanweisung nicht hinterlegt
        </span>
      )}
      {c.hasBescheid ? (
        <DownloadLink
          claimId={c.claimId}
          releaseId={c.releaseId}
          kind="bescheid"
        >
          Bescheid herunterladen
        </DownloadLink>
      ) : (
        <span className="text-[12px] font-semibold leading-[1.4] text-[#8c8c8c]">
          Bescheid liegt noch nicht vor
        </span>
      )}
    </div>
  );
}

function LineRow({
  c,
  line,
  first,
  view,
}: {
  c: QueueCase;
  line: QueueLine;
  first: boolean;
  view: QueueView;
}) {
  const [splitting, setSplitting] = useState(false);
  // An unpaid split can still be changed; a first proposal starts it.
  const parts = c.lines.filter((l) => l.kind === 'client');
  const splitParts =
    line.proposal ??
    (line.kind === 'client' &&
    line.parts === 2 &&
    line.part === 1 &&
    parts.every((l) => l.status === 'open')
      ? parts.map((l) => ({
          amount: l.amount,
          date: l.forecast?.date ?? l.plannedOn ?? view.today,
        }))
      : null);
  const waiting =
    line.part > 1 &&
    parts.some((l) => l.part < line.part && l.status === 'open');
  const valueDate = fmtDate(c.valueDate);
  const tick = (ok: boolean) => (
    <span
      className={`text-[12px] font-bold leading-[1.4] ${ok ? 'text-[#1f5f31]' : 'text-[#b42318]'}`}
      aria-label={ok ? 'Summe stimmt' : 'Summe stimmt nicht'}
    >
      {ok ? '✓' : '✗'}
    </span>
  );
  return (
    <>
      <div
        className={`${GRID} items-start py-2.5 ${c.priority ? 'bg-[#fff8e1]' : 'bg-white'}`}
      >
        <div className="space-y-1">
          {first ? (
            <CopyCell
              label="Mandant/in"
              value={c.clientName}
              copy={c.clientName}
            />
          ) : null}
          <p className="text-[11px] font-semibold leading-[1.4] text-[#4b4f58]">
            {transferLabel(line)}
          </p>
        </div>
        <CopyCell label="Eingang am" value={valueDate} copy={valueDate} />
        <CopyCell
          label="Eingang"
          value={euro(c.totalReceived)}
          copy={amountCopy(c.totalReceived)}
        />
        <CopyCell
          label="Kanzleigebühr"
          value={euro(c.lawFirmFee)}
          copy={amountCopy(c.lawFirmFee)}
        />
        <CopyCell
          label="ATLAES"
          value={euro(c.atlaesShare)}
          copy={amountCopy(c.atlaesShare)}
        />
        <div>{tick(c.sumOk)}</div>
        <CopyCell
          label="Empfänger"
          value={line.recipient}
          copy={line.recipient}
        />
        <CopyCell
          label="Betrag"
          value={euro(line.amount)}
          copy={amountCopy(line.amount)}
          strong
        />
        <LeftAfter line={line} view={view} />
        <CopyCell
          label="IBAN / Kontonummer"
          value={line.bic ? `${line.account} · ${line.bic}` : line.account}
          copy={line.account}
        />
        <div className="space-y-1">
          {line.bank ? (
            <CopyCell label="Bank" value={line.bank} copy={line.bank} />
          ) : (
            <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">—</span>
          )}
          {line.bankAddress && (
            <CopyCell
              label="Bankanschrift"
              value={line.bankAddress}
              copy={line.bankAddress}
            />
          )}
        </div>
        <CopyCell
          label="Zahlungsart"
          value={line.transferMethod}
          copy={line.transferMethod}
        />
        <CopyCell
          label="Verwendungszweck"
          value={line.reference}
          copy={line.reference}
        />
        <div>
          {line.status === 'paid' ? (
            <SmallChip tone="green">
              Überwiesen am {fmtDate(line.paidOn)}
            </SmallChip>
          ) : c.onHold ? (
            <SmallChip tone="warn">Gesperrt</SmallChip>
          ) : line.needsPlan ? (
            <p className="text-[11px] leading-[1.4] text-[#6b4d00]">
              ATLAES legt die Aufteilung fest
            </p>
          ) : line.proposal ? (
            <button
              type="button"
              onClick={() => setSplitting((x) => !x)}
              className="rounded-full bg-[#002691] px-3 py-1.5 text-[12px] font-bold leading-[1.3] text-white hover:bg-[#001d70] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] focus-visible:ring-offset-1"
            >
              Zwei Überweisungen planen
            </button>
          ) : waiting ? (
            <SmallChip tone="gray">
              {line.forecast
                ? `Geplant am ${fmtDate(line.forecast.date).slice(0, 6)}`
                : 'Nach Teilzahlung 1'}
            </SmallChip>
          ) : (
            <div className="flex flex-col items-start gap-1.5">
              <MarkPaid
                line={line}
                today={view.today}
                clientName={c.clientName}
                signedAt={c.zeSignedAt}
              />
              {splitParts && (
                <button
                  type="button"
                  onClick={() => setSplitting((x) => !x)}
                  className="text-[11px] font-semibold text-[#002691] hover:underline"
                >
                  Aufteilung ändern
                </button>
              )}
            </div>
          )}
          {line.remarks && (
            <p className="mt-1.5 text-[11px] leading-[1.4] text-[#4b4f58]">
              {line.remarks}
            </p>
          )}
        </div>
      </div>
      {splitting && splitParts && (
        <SplitTransfer
          line={line}
          parts={splitParts}
          view={view}
          onClose={() => setSplitting(false)}
        />
      )}
    </>
  );
}

/**
 * v1.6 §5: today's payments are the open lines planned for today within
 * the €50,000 limit; the rest waits for the next banking days in the same
 * order. A held or unplannable case is listed with the later ones.
 */
function plannedToday(c: QueueCase, today: string): boolean {
  if (c.onHold) return false;
  return c.lines.some(
    (l) =>
      l.status === 'open' &&
      !l.needsPlan &&
      (l.proposal?.[0]?.date ?? l.forecast?.date) === today
  );
}

function groups(view: QueueView) {
  const today = view.cases.filter((c) => plannedToday(c, view.today));
  const later = view.cases.filter((c) => !plannedToday(c, view.today));
  return [
    {
      key: 'today',
      title: 'Heute zu überweisen',
      note: `${count(today.length, 'Mandat', 'Mandate')} · Verbleibendes Tageslimit ${euro(view.remainingTodayEur)}`,
      cases: today,
    },
    {
      key: 'later',
      title: 'Nächste Bankarbeitstage',
      note: count(later.length, 'Mandat', 'Mandate'),
      cases: later,
    },
  ];
}

export function PayoutQueue() {
  const q = useQuery({
    queryKey: ['payout-queue'],
    queryFn: getPayoutQueue,
    // The free amount changes with every recorded transfer and every day.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);

  return (
    <div className="flex w-full flex-col items-center px-4 pb-24 pt-12 sm:px-6">
      <div className="flex w-full max-w-[1392px] flex-col gap-8">
        <div className="flex w-full flex-col gap-6 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
          <PageHead title="Überweisungen" />
        </div>
        {q.data && <DailyCapacity view={q.data} />}

        <div className="w-full overflow-x-auto rounded-2xl border border-[#c6c6c6]">
          <div className="min-w-[1452px]">
            <div className={`${GRID} bg-[#f1f1f1] py-2.5`} role="row">
              {HEAD.map((h) => (
                <span
                  key={h}
                  role="columnheader"
                  className={`font-semibold uppercase leading-[1.4] tracking-[0.02em] text-[#8c8c8c] ${
                    h === 'Verwendungszweck' ? 'text-[10px]' : 'text-[11px]'
                  }`}
                >
                  {h}
                </span>
              ))}
            </div>
            {q.isLoading && (
              <p className="border-t border-[#c6c6c6] px-4 py-10 text-[13px] text-[#8c8c8c]">
                Wird geladen …
              </p>
            )}
            {q.isError && (
              <div className="flex flex-col gap-2 border-t border-[#c6c6c6] px-4 py-10">
                <p role="alert" className="text-[13px] text-[#b42318]">
                  {portalError(q.error, LOAD_FAILED)}
                </p>
                <RetryButton onRetry={() => q.refetch()} />
              </div>
            )}
            {q.data && q.data.cases.length === 0 && (
              <p className="border-t border-[#c6c6c6] px-4 py-10 text-[13px] text-[#8c8c8c]">
                Heute stehen keine Überweisungen an.
              </p>
            )}
            {q.data &&
              groups(q.data).map((g) =>
                g.cases.length ? (
                  <div key={g.key}>
                    <div className="border-t border-[#c6c6c6] bg-[#f7f8fa] px-4 py-2 text-[12px] font-bold uppercase tracking-[0.02em] text-[#4b4f58]">
                      {g.title}
                      <span className="ml-2 font-normal normal-case tracking-normal text-[#8c8c8c]">
                        {g.note}
                      </span>
                    </div>
                    {g.cases.map((c) => (
                      <div key={c.releaseId}>
                        <CaseRow c={c} />
                        {c.lines.map((l, i) => (
                          <LineRow
                            key={l.id}
                            c={c}
                            line={l}
                            first={i === 0}
                            view={q.data}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                ) : null
              )}
          </div>
        </div>

        <div className="flex w-full justify-end">
          <div className="flex shrink-0 flex-col items-end gap-1">
            <button
              type="button"
              disabled={exporting || !q.data}
              onClick={async () => {
                setExporting(true);
                setExportErr(null);
                try {
                  await downloadPayoutCsv();
                } catch (e) {
                  setExportErr(
                    portalError(
                      e,
                      'Der Export ist fehlgeschlagen. Bitte versuchen Sie es erneut.'
                    )
                  );
                } finally {
                  setExporting(false);
                }
              }}
              className="inline-flex h-10 items-center whitespace-nowrap rounded-full border border-[#002691] bg-white px-[18px] text-[13px] font-bold leading-[1.4] text-[#002691] hover:bg-[#f3f6fc] disabled:border-[#c6c6c6] disabled:text-[#8c8c8c]"
            >
              {exporting ? 'Wird erstellt …' : 'Als CSV exportieren'}
            </button>
            {exportErr && (
              <span className="text-[12px] text-[#b42318]">{exportErr}</span>
            )}
          </div>
        </div>
        {q.data && q.data.recent.length > 0 && (
          <RecentTransfers rows={q.data.recent} today={q.data.today} />
        )}
      </div>
    </div>
  );
}
