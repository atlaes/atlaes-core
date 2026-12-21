'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDay } from '@/components/portal/ui';
import {
  apiError,
  downloadPayoutCsv,
  getCaseDownload,
  getPayoutQueue,
  isOverLimit,
  markLinePaid,
  money,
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
  'grid grid-cols-[112px_72px_80px_62px_70px_34px_104px_80px_96px_150px_88px_62px_130px_124px] gap-x-2 px-4';

const HEAD = [
  'Client name',
  'Value date',
  'Total received',
  'Law-firm fee',
  'ATLAES share',
  'Sum',
  'Recipient',
  'Amount',
  'Left after this transfer',
  'IBAN / account',
  'Bank',
  'SEPA/ SWIFT',
  'Verwendungszweck',
  'Status',
];

/** "1 Dec 2026, 10:12" in German time, whatever the computer is set to. */
const berlinTime = (v: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(v));

/** "Part 1 of 2 · Client (FX funding)". */
export function lineLabel(line: QueueLine): string {
  const what =
    line.kind === 'atlaes'
      ? 'ATLAES invoice'
      : line.route === 'B'
        ? 'Client (FX funding)'
        : line.route === 'C'
          ? 'Client (SWIFT)'
          : 'Client (SEPA)';
  return line.parts > 1 ? `Part ${line.part} of ${line.parts} · ${what}` : what;
}

function LeftAfter({ line, view }: { line: QueueLine; view: QueueView }) {
  const dash = (
    <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">—</span>
  );
  if (line.status === 'paid') return dash;
  if (line.needsPlan)
    return (
      <span className="text-[12px] leading-[1.4] text-[#6b4d00]">
        Over two days’ limit
      </span>
    );
  if (!line.forecast) return dash;
  const { date, leftAfter } = line.forecast;
  return (
    <div className="text-[12px] leading-[1.4] text-[#181818]">
      {date !== view.today && (
        <p className="font-semibold">
          {date === view.nextDay.date ? 'Next working day' : fmtDay(date)}
        </p>
      )}
      <p>€{money(leftAfter)}</p>
    </div>
  );
}

function MarkPaid({ line, today }: { line: QueueLine; today: string }) {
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
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setDate(today);
          m.reset();
          setOpen(true);
        }}
        className="inline-flex h-7 items-center whitespace-nowrap rounded-full bg-[#002691] px-3 text-[12px] font-bold leading-[1.4] text-white hover:bg-[#001d70] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] focus-visible:ring-offset-1"
      >
        Mark paid
      </button>
    );
  }
  return (
    <div className="flex w-[100px] flex-col gap-1.5">
      <label className="sr-only" htmlFor={`paid-${line.id}`}>
        Paid on
      </label>
      <input
        id={`paid-${line.id}`}
        type="date"
        value={date}
        max={today}
        onChange={(e) => {
          setDate(e.target.value);
          m.reset();
        }}
        className="h-7 w-full rounded-md border border-[#c6c6c6] px-1 text-[11px] text-[#181818] focus:border-[#002691] focus:outline-none"
      />
      <div className="flex gap-1">
        <button
          type="button"
          disabled={!date || m.isPending}
          onClick={() => m.mutate(isOverLimit(m.error))}
          className="h-7 flex-1 rounded-full bg-[#002691] text-[11px] font-bold text-white disabled:bg-[#c6c6c6]"
        >
          {m.isPending ? '…' : isOverLimit(m.error) ? 'Confirm' : 'Paid'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="h-7 rounded-full px-1.5 text-[11px] font-semibold text-[#4b4f58]"
          aria-label="Cancel"
        >
          ✕
        </button>
      </div>
      {m.isError && (
        <p className="text-[11px] leading-[1.3] text-[#b42318]">
          {apiError(m.error, 'Could not save')}
        </p>
      )}
    </div>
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
          setErr(apiError(e, 'Download not available'));
        } finally {
          setBusy(false);
        }
      }}
      className={`whitespace-nowrap text-[12px] font-semibold leading-[1.4] hover:underline ${
        err ? 'text-[#b42318]' : 'text-[#002691]'
      }`}
    >
      {err ? `${children} — not available` : children}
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
        <SmallChip tone="green">
          ZE ✓ signed {berlinTime(c.zeSignedAt)}
        </SmallChip>
      )}
      {c.priority && (
        <SmallChip tone="warn">⚑ Priority payout requested</SmallChip>
      )}
      {c.clientSent > 0 && c.clientSent < c.clientAmount && (
        <SmallChip tone="blue">
          Partially transferred · €{money(c.clientSent)} of €
          {money(c.clientAmount)} · €{money(c.clientAmount - c.clientSent)}{' '}
          outstanding
        </SmallChip>
      )}
      {c.onHold && (
        <SmallChip tone="warn">On hold by ATLAES — do not transfer</SmallChip>
      )}
      <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">
        {c.invoiceNumber ? `Invoice ${c.invoiceNumber}` : 'Invoice pending'}
      </span>
      <span className="flex-1" />
      {c.hasZe ? (
        <DownloadLink claimId={c.claimId} releaseId={c.releaseId} kind="ze">
          Download ZE
        </DownloadLink>
      ) : (
        <span className="text-[12px] font-semibold leading-[1.4] text-[#8c8c8c]">
          ZE not stored
        </span>
      )}
      {c.hasBescheid ? (
        <DownloadLink
          claimId={c.claimId}
          releaseId={c.releaseId}
          kind="bescheid"
        >
          Download Bescheid
        </DownloadLink>
      ) : (
        <span className="text-[12px] font-semibold leading-[1.4] text-[#8c8c8c]">
          Bescheid not yet received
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
  const valueDate = fmtDay(c.valueDate);
  const tick = (ok: boolean) => (
    <span
      className={`text-[12px] font-bold leading-[1.4] ${ok ? 'text-[#1f5f31]' : 'text-[#b42318]'}`}
      aria-label={ok ? 'yes' : 'no'}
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
              label="client name"
              value={c.clientName}
              copy={c.clientName}
            />
          ) : null}
          <p className="text-[11px] font-semibold leading-[1.4] text-[#4b4f58]">
            {lineLabel(line)}
          </p>
        </div>
        <CopyCell label="value date" value={valueDate} copy={valueDate} />
        <CopyCell
          label="total received"
          value={money(c.totalReceived)}
          copy={money(c.totalReceived)}
        />
        <CopyCell
          label="law-firm fee"
          value={money(c.lawFirmFee)}
          copy={money(c.lawFirmFee)}
        />
        <CopyCell
          label="ATLAES share"
          value={money(c.atlaesShare)}
          copy={money(c.atlaesShare)}
        />
        <div>{tick(c.sumOk)}</div>
        <CopyCell
          label="recipient"
          value={line.recipient}
          copy={line.recipient}
        />
        <CopyCell
          label="amount"
          value={money(line.amount)}
          copy={money(line.amount)}
          strong
        />
        <LeftAfter line={line} view={view} />
        <CopyCell
          label="IBAN / account"
          value={line.bic ? `${line.account} · ${line.bic}` : line.account}
          copy={line.account}
        />
        <div className="space-y-1">
          {line.bank ? (
            <CopyCell label="bank" value={line.bank} copy={line.bank} />
          ) : (
            <span className="text-[12px] leading-[1.4] text-[#8c8c8c]">—</span>
          )}
          {line.bankAddress && (
            <CopyCell
              label="bank address"
              value={line.bankAddress}
              copy={line.bankAddress}
            />
          )}
        </div>
        <CopyCell
          label="transfer type"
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
            <SmallChip tone="green">Paid {fmtDay(line.paidOn)}</SmallChip>
          ) : c.onHold ? (
            <SmallChip tone="warn">On hold</SmallChip>
          ) : line.needsPlan ? (
            <p className="text-[11px] leading-[1.4] text-[#6b4d00]">
              Waiting for ATLAES to approve separate transfers
            </p>
          ) : line.proposal ? (
            <button
              type="button"
              onClick={() => setSplitting((x) => !x)}
              className="rounded-full bg-[#002691] px-3 py-1.5 text-[12px] font-bold leading-[1.3] text-white hover:bg-[#001d70] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] focus-visible:ring-offset-1"
            >
              Plan two transfers
            </button>
          ) : waiting ? (
            <SmallChip tone="gray">
              {line.forecast
                ? `Planned ${fmtDay(line.forecast.date).replace(/ \d{4}$/, '')}`
                : 'After part 1'}
            </SmallChip>
          ) : (
            <div className="flex flex-col items-start gap-1.5">
              <MarkPaid line={line} today={view.today} />
              {splitParts && (
                <button
                  type="button"
                  onClick={() => setSplitting((x) => !x)}
                  className="text-[11px] font-semibold text-[#002691] hover:underline"
                >
                  Change split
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
          <PageHead eyebrow="Übersicht Überweisungen" title="Payout queue">
            One row per transfer line, oldest signed instruction first. A case
            leaves the view when all its lines are marked paid. Every field
            copies with one click for the Sparkasse online-banking mask.
          </PageHead>
        </div>
        {q.data && <DailyCapacity view={q.data} />}

        <div className="w-full overflow-x-auto rounded-2xl border border-[#c6c6c6]">
          <div className="min-w-[1390px]">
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
                Loading…
              </p>
            )}
            {q.isError && (
              <p className="border-t border-[#c6c6c6] px-4 py-10 text-[13px] text-[#b42318]">
                {apiError(q.error, 'The payout queue could not be loaded.')}
              </p>
            )}
            {q.data && q.data.cases.length === 0 && (
              <p className="border-t border-[#c6c6c6] px-4 py-10 text-[13px] text-[#8c8c8c]">
                No open transfer lines.
              </p>
            )}
            {q.data?.cases.map((c) => (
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
        </div>

        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <p className="text-[13px] leading-[1.5] text-[#8c8c8c]">
            The client’s payment (or the funding of the currency conversion)
            comes first, then the ATLAES invoice with the invoice number as
            Verwendungszweck. The law-firm fee stays with you, so it has no
            line. “Left after this transfer” is a plan based on the payments
            recorded here; it is not the account balance. Priority requests do
            not change the order.
          </p>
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
                  setExportErr(apiError(e, 'Export failed'));
                } finally {
                  setExporting(false);
                }
              }}
              className="inline-flex h-10 items-center whitespace-nowrap rounded-full border border-[#002691] bg-white px-[18px] text-[13px] font-bold leading-[1.4] text-[#002691] hover:bg-[#f3f6fc] disabled:border-[#c6c6c6] disabled:text-[#8c8c8c]"
            >
              {exporting ? 'Exporting…' : 'Export CSV'}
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
