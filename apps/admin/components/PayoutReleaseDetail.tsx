'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPayoutDetail,
  openInstruction,
  payoutDetailKey,
  showBankDetails,
  type PayoutDetail,
  type PayoutInstructionView,
} from '@/lib/payout-detail-api';
import { payoutAnchor, payoutDone } from '@/lib/payout-detail-rules';
import { PAYOUT_OVERVIEW_KEY } from '@/lib/payouts-overview-api';
import { AssignmentPanel } from '@/components/AssignmentPanel';
import { BankChangePanel } from '@/components/BankChangePanel';
import { RefundConfirmationPanel } from './RefundConfirmationPanel';
import { ReturnedPaymentPanel } from '@/components/ReturnedPaymentPanel';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import { ManagerOnly } from '@/components/ManagerOnly';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import {
  Button,
  ErrorText,
  Fact,
  FactGroup,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';

const money = (n: number, currency = 'EUR') =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(n);

/**
 * One payout with everything about it (launch handover ch. 08). The
 * Payouts list links here; it then opens by itself.
 */
export function PayoutReleaseDetail({
  claimId,
  releaseId,
  title,
  today,
  templateLabels,
  onChanged,
}: {
  claimId: string;
  releaseId: string;
  title: string;
  today: string;
  templateLabels: Record<string, string>;
  onChanged: () => void;
}) {
  const anchor = payoutAnchor(releaseId);
  const [open, setOpen] = useState(false);
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    if (window.location.hash !== `#${anchor}`) return;
    setOpen(true);
    setLinked(true);
  }, [anchor]);
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: payoutDetailKey(claimId, releaseId),
    queryFn: () => getPayoutDetail(claimId, releaseId),
    enabled: open,
  });
  useScrollToHash(linked && !!q.data, anchor, anchor);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: PAYOUT_OVERVIEW_KEY });
    // Reloads the claim's payout data, this detail included.
    onChanged();
  };
  return (
    <div
      id={anchor}
      className="scroll-mt-24 rounded-md border border-gray-200 p-3"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="font-medium text-gray-900">{title}</span>
        <span className="text-xs text-brand-dark underline">
          {open ? 'Close' : 'Open payout'}
        </span>
      </button>
      {open &&
        (q.isLoading ? (
          <Spinner />
        ) : q.isError || !q.data ? (
          <ErrorText error={q.error} fallback="Could not load the payout" />
        ) : (
          <Body
            d={q.data}
            today={today}
            templateLabels={templateLabels}
            onDone={refresh}
          />
        ))}
    </div>
  );
}

function DocLink({ url, children }: { url: string | null; children: string }) {
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-brand-dark underline"
    >
      {children}
    </a>
  ) : null;
}

function Body({
  d,
  today,
  templateLabels,
  onDone,
}: {
  d: PayoutDetail;
  today: string;
  templateLabels: Record<string, string>;
  onDone: () => void;
}) {
  return (
    <div className="mt-3 space-y-4 text-sm">
      <State d={d} />
      <Amounts d={d} />
      <Instruction
        claimId={d.claimId}
        releaseId={d.releaseId}
        title={
          d.instruction.version > 1
            ? `Payment instruction (version ${d.instruction.version})`
            : 'Payment instruction'
        }
        i={d.instruction}
      />
      {d.superseded.map((i) => (
        <Instruction
          key={i.version}
          claimId={d.claimId}
          releaseId={d.releaseId}
          title={`Replaced instruction (version ${i.version}), not used any more`}
          i={i}
        />
      ))}
      <Transfers d={d} />
      {d.claimHold && (
        <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          The whole case has a payout hold
          {d.claimHold.reason ? `: ${d.claimHold.reason}` : ''}.
        </p>
      )}
      <ClosedCaseLock control="payoutRelease">
        <AssignmentPanel
          claimId={d.claimId}
          releaseId={d.releaseId}
          onDone={onDone}
        />
        <ReturnedPaymentPanel detail={d} today={today} onDone={onDone} />
        <BankChangePanel detail={d} today={today} onDone={onDone} />
        <RefundConfirmationPanel claimId={d.claimId} releaseId={d.releaseId} />
      </ClosedCaseLock>
      <History title="Investigation">
        {(d.investigation?.entries ?? []).map((e) => (
          <li key={e.id}>
            {formatDate(e.at, true)} · {e.action ?? 'Follow-up'}
          </li>
        ))}
      </History>
      <History title="Tasks of this payout">
        {d.tasks.map((t) => (
          <li key={t.id}>
            {t.open ? 'Open' : 'Done'} · {t.label} · {formatDate(t.at, true)}
          </li>
        ))}
      </History>
      <History title="Messages about this payout">
        {d.messages.map((m) => (
          <li key={m.id}>
            {templateLabels[m.template] ?? m.template} ·{' '}
            {formatDate(m.at, true)}
            {m.status === 'sent' ? '' : ' · sending…'}
          </li>
        ))}
      </History>
    </div>
  );
}

function State({ d }: { d: PayoutDetail }) {
  const s = d.state;
  if (!s) return null;
  return (
    <div className="space-y-1">
      <StatusDot
        tone={
          payoutDone(s)
            ? 'good'
            : s.status === 'not_received' || s.status === 'on_hold'
              ? 'bad'
              : 'info'
        }
        wrap
      >
        {s.statusLabel}
        {s.progress ? ` · so far: ${s.progress}` : ''}
      </StatusDot>
      <p className="text-xs text-gray-600">
        {[s.reason, s.nextAction, s.owner].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}

function Amounts({ d }: { d: PayoutDetail }) {
  const { figures: f, decision } = d;
  const split = f.breakdown.allocation;
  return (
    <FactGroup title="Amounts">
      {f.breakdown.rows.map((r) => (
        <Fact key={r.kind} label={r.label} value={r.amount} />
      ))}
      <Fact label="To the client" value={money(f.netEur)} />
      {split && (
        <Fact
          label="Service fee: law firm / ATLAES"
          value={`${split.lawFirm} / ${split.atlaes}`}
        />
      )}
      <Fact label="Received on" value={formatDate(f.receivedOn)} />
      <Fact label="Invoice" value={f.invoiceNumber} />
      {decision && (
        <Fact
          label="Decision"
          value={
            <>
              {decision.refundAmountEur !== null
                ? `${money(decision.refundAmountEur)} `
                : ''}
              {decision.date ? `of ${formatDate(decision.date)} ` : ''}
              <DocLink url={decision.url}>Open decision</DocLink>
            </>
          }
        />
      )}
    </FactGroup>
  );
}

function Transfers({ d }: { d: PayoutDetail }) {
  const s = d.state;
  const out = d.dispatch;
  return (
    <FactGroup title="Transfers">
      {d.transfers
        .filter((t) => t.kind === 'client')
        .map((t) => (
          <Fact
            key={t.id}
            label={`${s?.method === 'FX' ? 'Funding to SummitFX' : 'Transfer'}${
              t.parts > 1 ? ` ${t.part} of ${t.parts}` : ''
            }`}
            value={`${money(t.amountEur)} · ${
              t.paidOn
                ? `sent ${formatDate(t.paidOn)}`
                : t.plannedOn
                  ? `planned for ${formatDate(t.plannedOn)}`
                  : 'open'
            }`}
          />
        ))}
      {out && (
        <Fact
          label="Sent by SummitFX"
          value={`${
            out.amount !== null && out.currency
              ? `${money(out.amount, out.currency)} · `
              : ''
          }${formatDate(out.on)}`}
        />
      )}
      {s && <Fact label="Outstanding" value={money(s.outstandingEur)} />}
      {d.expectedArrival && (
        <Fact label="Expected arrival" value={formatDate(d.expectedArrival)} />
      )}
      {d.receipt && (
        <Fact
          label="Receipt"
          value={`${d.receipt.status === 'confirmed' ? 'Confirmed' : 'Reported missing'} ${formatDate(d.receipt.at, true)}`}
        />
      )}
      {d.completion && (
        <Fact
          label="Completed"
          value={`${formatDate(d.completion.at)} · ${
            d.completion.reason === 'no_issue_reported'
              ? 'No issue reported'
              : 'Receipt confirmed'
          }`}
        />
      )}
      {d.summaries.map((x) => (
        <Fact
          key={x.id}
          label={`Payment summary ${x.version}`}
          value={
            <>
              {x.status} <DocLink url={x.url}>Open</DocLink>
            </>
          }
        />
      ))}
    </FactGroup>
  );
}

function History({
  title,
  children,
}: {
  title: string;
  children: ReactNode[];
}) {
  if (!children.length) return null;
  return (
    <section className="border-t border-gray-200 pt-3">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
        {title}
      </h3>
      <ul className="space-y-1 text-xs text-gray-600">{children}</ul>
    </section>
  );
}

function Instruction({
  claimId,
  releaseId,
  title,
  i,
}: {
  claimId: string;
  releaseId: string;
  title: string;
  i: PayoutInstructionView;
}) {
  // Kept on this screen only, and gone when it is closed.
  const full = useMutation({
    mutationFn: () => showBankDetails(claimId, releaseId, i.version),
    gcTime: 0,
  });
  const file = useMutation({
    mutationFn: () => openInstruction(claimId, releaseId, i.version),
    gcTime: 0,
    onSuccess: (url) => {
      if (url) window.open(url, '_blank', 'noopener');
    },
  });
  const b = i.beneficiary;
  if (!b)
    return (
      <FactGroup title={title}>
        <Fact
          label="Status"
          value="Not signed yet. Bank details count once the client has signed."
          wide
        />
      </FactGroup>
    );
  const shown = full.data?.version === i.version ? full.data.rows : null;
  const rows = shown ?? [
    { label: 'Account holder', value: b.holder },
    { label: 'Bank', value: b.bank },
    { label: 'Country', value: b.country },
    { label: 'Currency', value: b.currency },
    { label: b.accountLabel, value: b.accountEnding },
  ];
  return (
    <div className="space-y-2">
      <FactGroup title={title}>
        <Fact label="Signed" value={formatDate(i.signedAt, true)} />
        <Fact
          label="Document"
          value={
            <>
              {i.documentNumber}{' '}
              {i.hasDocument && (
                <ManagerOnly
                  capability="payout.bank_details"
                  text="Your role does not open signed instructions."
                >
                  <ClosedCaseLock control="payoutRelease">
                    <button
                      type="button"
                      title="Recorded in the audit log"
                      disabled={file.isPending}
                      onClick={() => file.mutate()}
                      className="text-brand-dark underline"
                    >
                      Open signed instruction
                    </button>
                  </ClosedCaseLock>
                </ManagerOnly>
              )}
            </>
          }
        />
        <Fact label="Method" value={i.method} />
        {rows.map((r) => (
          <Fact key={r.label} label={r.label} value={r.value} />
        ))}
      </FactGroup>
      {shown ? (
        <Button size="sm" onClick={() => full.reset()}>
          Hide bank details
        </Button>
      ) : (
        <ManagerOnly
          capability="payout.bank_details"
          text="Your role does not show full bank details."
        >
          <ClosedCaseLock control="payoutRelease">
            <Button
              size="sm"
              disabled={full.isPending}
              title="Recorded in the audit log"
              onClick={() => full.mutate()}
            >
              Show bank details
            </Button>
          </ClosedCaseLock>
        </ManagerOnly>
      )}
      {file.isError && (
        <ErrorText
          error={file.error}
          fallback="Could not open the signed instruction"
        />
      )}
      {full.isError && (
        <ErrorText
          error={full.error}
          fallback="Could not show the bank details"
        />
      )}
    </div>
  );
}
