'use client';

import { useState } from 'react';
import { amountCopy, euro, fmtDate } from '@/lib/portal/format';
import { transferLabel } from '@/lib/portal/labels';
import {
  INSTRUCTION_CHANGED,
  transferBlockedText,
} from '@/lib/portal/payout-hold';
import {
  ACCOUNT_NEW,
  accountHeading,
  accountLabel,
  bankLine,
} from '@/lib/portal/transfers';
import type { QueueLine, QueueRelease, QueueView } from './api';
import { CopyValue, cx, linkClass, primaryClass } from './bits';
import { DocumentButton, type OpenDocument } from './PayoutDocument';
import { mandate } from './RecordTransfer';
import { SplitTransfer } from './SplitTransfer';

/** Columns of the transfers; below `lg` each transfer is a small card. */
const GRID =
  'lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_150px] lg:gap-x-4';

export interface BlockActions {
  /** Transfer whose values were copied last. */
  marked: string | null;
  onCopied: (lineId: string) => void;
  onRecord: (release: QueueRelease, line: QueueLine) => void;
  onDocument: (doc: OpenDocument) => void;
}

/** One payout: whose it is, its documents, its totals once, its transfers. */
export function ReleaseBlock({
  release: r,
  view,
  showDay,
  actions,
}: {
  release: QueueRelease;
  view: QueueView;
  /** Under "Nächste Bankarbeitstage": the planned day of each transfer. */
  showDay?: boolean;
  actions: BlockActions;
}) {
  const open = (kind: 'ze' | 'bescheid') =>
    actions.onDocument({
      claimId: r.claimId,
      releaseId: r.releaseId,
      kind,
      subline: mandate(r),
    });
  const totals = [
    `Eingang am ${fmtDate(r.receivedOn)} ${euro(r.received)}`,
    r.lawFirmFee > 0 && `Kanzleigebühr ${euro(r.lawFirmFee)}`,
    r.atlaesShare > 0 && `ATLAES ${euro(r.atlaesShare)}`,
  ].filter(Boolean);
  const heads = [
    'Empfänger',
    accountHeading(r.lines),
    'Betrag',
    'Verwendungszweck',
    'Limit danach',
  ];
  return (
    <article className="overflow-hidden rounded-2xl border border-[#e1e5ee] bg-white">
      <header className="flex flex-col gap-1.5 px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 className="min-w-0 break-words text-[16px] font-bold leading-[1.3] text-[#181818]">
            {r.clientName}
          </h3>
          {r.aktenzeichen && (
            <span className="text-[14px] text-[#4b4f58]">
              AZ {r.aktenzeichen}
            </span>
          )}
          {r.signedAt && (
            <span className="rounded-full bg-[#dcecdf] px-2.5 py-1 text-[12px] font-semibold leading-[1.3] text-[#1f5f31]">
              <span aria-hidden>✓ </span>ZE vom {fmtDate(r.signedAt)}
            </span>
          )}
          {r.priority && (
            <span className="rounded-full bg-[#fbefc7] px-2.5 py-1 text-[12px] font-semibold leading-[1.3] text-[#6b4d00]">
              Vorrang
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-5 gap-y-1 sm:ml-auto">
            <DocumentButton
              kind="ze"
              available={r.hasInstruction}
              onOpen={() => open('ze')}
            />
            <DocumentButton
              kind="bescheid"
              available={r.hasDecision}
              onOpen={() => open('bescheid')}
            />
          </span>
        </div>
        <p className="text-[14px] leading-[1.45] text-[#4b4f58]">
          {totals.join(' · ')}
        </p>
        {(r.onHold || r.instructionChanged) && (
          <p className="rounded-lg bg-[#fbefc7] px-3 py-2 text-[13px] font-semibold leading-[1.4] text-[#6b4d00]">
            {r.onHold ? transferBlockedText(r.holdReason) : INSTRUCTION_CHANGED}
          </p>
        )}
      </header>
      <div
        aria-hidden
        className={cx(
          GRID,
          'hidden bg-[#eaf0fa] px-5 py-2 text-[12px] font-semibold text-[#4b4f58]'
        )}
      >
        {heads.map((h, i) => (
          <span key={h} className={i === 4 ? 'text-right' : undefined}>
            {h}
          </span>
        ))}
        <span />
      </div>
      <ul className="divide-y divide-[#e1e5ee]">
        {r.lines.map((l) => (
          <TransferRow
            key={l.id}
            release={r}
            line={l}
            view={view}
            showDay={showDay}
            actions={actions}
          />
        ))}
      </ul>
    </article>
  );
}

function Label({ children }: { children: string }) {
  return (
    <span className="block text-[12px] font-semibold text-[#6b6b6b] lg:sr-only">
      {children}
    </span>
  );
}

function TransferRow({
  release: r,
  line: l,
  view,
  showDay,
  actions,
}: {
  release: QueueRelease;
  line: QueueLine;
  view: QueueView;
  showDay?: boolean;
  actions: BlockActions;
}) {
  const [splitting, setSplitting] = useState(false);
  const marked = actions.marked === l.id;
  const copied = () => actions.onCopied(l.id);
  // Values of a stopped transfer are not there to be copied into the bank.
  const value = (label: string, v: string, className?: string, copy = v) => (
    <span className={cx('break-words', className)}>
      {r.onHold || l.state === 'no_account' ? (
        v
      ) : (
        <CopyValue label={label} copy={copy} onCopied={copied}>
          {v}
        </CopyValue>
      )}
    </span>
  );
  const sub =
    'mt-0.5 block break-words text-[12px] leading-[1.4] text-[#6b6b6b]';
  return (
    <li
      data-marked={marked || undefined}
      className={cx(marked && 'bg-[#eaf0fa] shadow-[inset_4px_0_0_#002691]')}
    >
      <div
        className={cx(
          GRID,
          'grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 text-[14px] leading-[1.45] text-[#181818] lg:items-start lg:gap-y-0'
        )}
      >
        <div className="min-w-0">
          <Label>Empfänger</Label>
          {value('Empfänger', l.recipient, 'font-semibold')}
          <span
            className={cx(
              'mt-0.5 block text-[12px] font-semibold leading-[1.4]',
              l.route === 'B' && l.kind === 'client'
                ? 'text-[#6b3fa0]'
                : 'text-[#4b4f58]'
            )}
          >
            {transferLabel(l)}
          </span>
        </div>
        <div className="order-3 col-span-2 min-w-0 lg:order-none lg:col-span-1">
          <Label>{accountLabel(l.account)}</Label>
          {value(accountLabel(l.account), l.account, 'tabular-nums')}
          <span className={sub}>{bankLine(l)}</span>
          {l.accountChanged && !r.onHold && (
            <span className="mt-0.5 block text-[12px] font-semibold leading-[1.4] text-[#6b4d00]">
              {ACCOUNT_NEW}
            </span>
          )}
          {l.bic && (
            <span className={sub}>BIC/SWIFT {value('BIC/SWIFT', l.bic)}</span>
          )}
          {l.routing && (
            <span className={sub}>
              {l.routing.label} {value(l.routing.label, l.routing.value)}
            </span>
          )}
          {l.bankAddress && (
            <span className={sub}>
              Bankanschrift {value('Bankanschrift', l.bankAddress)}
            </span>
          )}
        </div>
        <div className="min-w-0 text-right lg:text-left">
          <Label>Betrag</Label>
          {l.state === 'split' || l.state === 'plan' ? (
            // Not one transfer: the parts get their own amounts.
            <span className="font-bold tabular-nums">{euro(l.amount)}</span>
          ) : (
            value(
              'Betrag',
              euro(l.amount),
              'font-bold tabular-nums',
              amountCopy(l.amount)
            )
          )}
        </div>
        <div className="order-4 min-w-0 lg:order-none">
          <Label>Verwendungszweck</Label>
          {value('Verwendungszweck', l.reference)}
        </div>
        <div className="order-5 min-w-0 text-right tabular-nums text-[#4b4f58] lg:order-none">
          <Label>Limit danach</Label>
          {l.leftAfter === null ? '—' : euro(l.leftAfter)}
          {showDay && l.plannedOn && (
            <span className={sub}>am {fmtDate(l.plannedOn)}</span>
          )}
        </div>
        <div className="col-span-2 flex flex-col items-stretch gap-1.5 lg:col-span-1">
          {!r.onHold && (
            <Action
              line={l}
              onRecord={() => actions.onRecord(r, l)}
              onSplit={() => setSplitting((x) => !x)}
            />
          )}
        </div>
      </div>
      {splitting && l.split && !r.onHold && (
        <SplitTransfer
          line={l}
          parts={l.split}
          view={view}
          onClose={() => setSplitting(false)}
        />
      )}
    </li>
  );
}

function Action({
  line: l,
  onRecord,
  onSplit,
}: {
  line: QueueLine;
  onRecord: () => void;
  onSplit: () => void;
}) {
  const note = 'text-[13px] leading-[1.4] text-[#6b4d00]';
  switch (l.state) {
    case 'split':
      return l.split ? (
        <button type="button" className={primaryClass} onClick={onSplit}>
          Überweisung aufteilen
        </button>
      ) : null;
    case 'plan':
      return <p className={note}>ATLAES legt die Aufteilung fest.</p>;
    case 'earlier_part':
      return (
        <p className={note}>
          Bitte erfassen Sie zuerst die frühere Teilzahlung.
        </p>
      );
    case 'no_account':
      return (
        <p className={note}>
          Noch kein Konto hinterlegt. Bitte wenden Sie sich an ATLAES.
        </p>
      );
    default:
      return (
        <>
          <button type="button" className={primaryClass} onClick={onRecord}>
            Als überwiesen markieren
          </button>
          {l.split && (
            <button type="button" className={linkClass} onClick={onSplit}>
              Aufteilung ändern
            </button>
          )}
        </>
      );
  }
}
