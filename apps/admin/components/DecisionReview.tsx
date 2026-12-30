'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  resolveReport,
  saveDecisionPeriods,
  type DecisionPeriod,
  type DecisionReport,
  type EscrowDecision,
} from '@/lib/escrow-payout-api';
import { ENDED_CLIENT_TEXT } from '@/lib/release-status';
import {
  Button,
  ErrorText,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const euro = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'EUR',
});

interface Row {
  from: string;
  to: string;
  entgelt: string;
  contributions: string;
}

const toRow = (p: DecisionPeriod): Row => ({
  from: p.from,
  to: p.to,
  entgelt: p.entgeltEur === null ? '' : p.entgeltEur.toFixed(2),
  contributions:
    p.contributionsEur === null ? '' : p.contributionsEur.toFixed(2),
});

/** Plain "1234.56", as number inputs deliver it; empty = not on file. */
const amount = (v: string): number | null => (v === '' ? null : Number(v));

/**
 * Periods and amounts of the published decision. The client sees them as a
 * table only when the contributions add up to the approved amount.
 */
export function DecisionPeriods({
  claimId,
  decision,
  onDone,
}: {
  claimId: string;
  decision: EscrowDecision;
  onDone: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(decision.periods.map(toRow));
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      saveDecisionPeriods(
        claimId,
        decision.decisionId,
        rows.map((r) => ({
          from: r.from,
          to: r.to,
          entgeltEur: amount(r.entgelt),
          contributionsEur: amount(r.contributions),
        }))
      ),
    onSuccess: () => {
      setEditing(false);
      onDone();
    },
  });
  const set = (i: number, patch: Partial<Row>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const sum =
    rows.reduce(
      (cents, r) => cents + Math.round(Number(r.contributions || 0) * 100),
      0
    ) / 100;
  const approved = decision.refundAmountEur;
  const incomplete = rows.some((r) => !r.from || !r.to || r.from > r.to);

  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <StatusDot
        tone={
          decision.periodsCheck === 'ok'
            ? 'good'
            : decision.periodsCheck === 'check'
              ? 'bad'
              : 'wait'
        }
      >
        {decision.periodsCheck === 'ok'
          ? 'Periods add up to the approved amount'
          : decision.periodsCheck === 'check'
            ? 'Check the periods: they do not add up to the approved amount'
            : 'No periods on file'}
      </StatusDot>
      <p className="text-xs text-gray-600">
        {!decision.openToClient &&
          (decision.endedUndecided
            ? `${ENDED_CLIENT_TEXT} `
            : 'The client sees nothing yet. ')}
        {decision.periodsCheck === 'ok'
          ? decision.openToClient
            ? 'The client sees the table.'
            : 'Once the payout is open, the client sees the table.'
          : decision.openToClient
            ? 'The client sees the decision and the approved amount, but no table.'
            : 'Once the payout is open, the client sees the decision and the approved amount, but no table.'}{' '}
        Contributions {euro.format(sum)} · approved{' '}
        {approved === null ? 'amount missing' : euro.format(approved)}
        {decision.documentUrl && (
          <>
            {' · '}
            <a
              href={decision.documentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              Open the decision
            </a>
          </>
        )}
      </p>
      {editing ? (
        <>
          <div className="space-y-2">
            {rows.map((r, i) => (
              <div
                key={i}
                className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]"
              >
                <input
                  type="date"
                  aria-label={`Period ${i + 1} from`}
                  value={r.from}
                  onChange={(e) => set(i, { from: e.target.value })}
                  className={inputClass}
                />
                <input
                  type="date"
                  aria-label={`Period ${i + 1} to`}
                  value={r.to}
                  onChange={(e) => set(i, { to: e.target.value })}
                  className={inputClass}
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Entgelt €"
                  aria-label={`Period ${i + 1} Entgelt in euros`}
                  value={r.entgelt}
                  onChange={(e) => set(i, { entgelt: e.target.value })}
                  className={inputClass}
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Contributions €"
                  aria-label={`Period ${i + 1} contributions in euros`}
                  value={r.contributions}
                  onChange={(e) => set(i, { contributions: e.target.value })}
                  className={inputClass}
                />
                <Button
                  size="sm"
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() =>
                setRows([
                  ...rows,
                  { from: '', to: '', entgelt: '', contributions: '' },
                ])
              }
            >
              Add a period
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={save.isPending || incomplete}
              onClick={() => save.mutate()}
            >
              Save periods
            </Button>
            <Button
              size="sm"
              disabled={save.isPending}
              onClick={() => {
                setRows(decision.periods.map(toRow));
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" onClick={() => setEditing(true)}>
          {rows.length ? 'Correct the periods' : 'Enter the periods'}
        </Button>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the periods" />
      )}
    </div>
  );
}

/** What the client reported; it never blocks the payout by itself. */
export function DecisionReports({
  reports,
  onDone,
}: {
  reports: DecisionReport[];
  onDone: () => void;
}) {
  const resolve = useMutation({
    mutationFn: (id: string) => resolveReport(id),
    onSuccess: onDone,
  });
  if (!reports.length) return null;
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Client reports on the decision
      </h3>
      {reports.map((r) => (
        <div
          key={r.id}
          className="space-y-2 rounded-md border border-gray-200 p-3"
        >
          <StatusDot tone={r.status === 'done' ? 'good' : 'wait'}>
            {r.status === 'done'
              ? 'Checked'
              : r.evidence === 'received'
                ? 'To check: payslips received'
                : 'To check: the client has no evidence yet'}
          </StatusDot>
          <p className="whitespace-pre-wrap break-words text-gray-800">
            {r.description}
          </p>
          {r.files.length > 0 && (
            <ul className="space-y-1 text-xs">
              {r.files.map((f) => (
                <li key={f.id}>
                  {f.url ? (
                    <a
                      href={f.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      {f.name}
                    </a>
                  ) : (
                    f.name
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-gray-500">
            Reported {formatDate(r.createdAt, true)}. Compare the affected
            months with the employee pension deductions. No objection was filed;
            refer legal questions to Vividius.
          </p>
          {r.status !== 'done' && (
            <Button
              size="sm"
              disabled={resolve.isPending}
              onClick={() => resolve.mutate(r.id)}
            >
              Mark as checked
            </Button>
          )}
        </div>
      ))}
      {resolve.isError && (
        <ErrorText error={resolve.error} fallback="Could not save" />
      )}
    </div>
  );
}
