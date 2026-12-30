'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  assignPayment,
  assignQuestion,
  dismissPayment,
  getUnmatchedPayments,
  searchPaymentCases,
  OUTSIDE_PAYMENTS_KEY,
  UNMATCHED_PAYMENTS_KEY,
  type AssignConfirmation,
  type ReconciliationCase,
  type UnmatchedPayment,
} from '@/lib/reconciliation-api';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  PageHeader,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { ManagerOnly } from '@/components/ManagerOnly';
import { OutsideForm } from '@/components/OutsideHandoff';
import { OutsidePayments } from '@/components/OutsidePayments';

/**
 * Reconciliation queue: escrow receipts from the firms' account statements
 * that matched no case automatically (no VSNR / Aktenzeichen, or several
 * cases fit), possible duplicates, and credits whose booking failed or was
 * interrupted. Assigning one records E1 "Funds received" on the case with
 * the fee; the GPR invoice waits for the match with the decision.
 */

const eur = (n: number | null) =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: 'EUR',
      }).format(n);

const caseLabel = (c: ReconciliationCase) =>
  [c.name || 'Unnamed case', c.lawFirmRef ? `AZ ${c.lawFirmRef}` : null, c.vsnr]
    .filter(Boolean)
    .join(' · ');

export default function PaymentsPage() {
  const lines = useQuery({
    queryKey: UNMATCHED_PAYMENTS_KEY,
    queryFn: getUnmatchedPayments,
  });

  return (
    <div>
      <PageHeader
        title="Unmatched payments"
        subtitle="Refunds on the escrow account that no case could be matched to from the payment reference. Assign each to its case (this records “Funds received” and fixes the fee; the invoice and the client’s invitation follow once the published decision is matched to these funds, for CompanyPension right away) or dismiss it if it is not a refund."
      />
      {lines.isLoading && <Spinner />}
      {lines.isError && (
        <ErrorText error={lines.error} fallback="Could not load payments" />
      )}
      {lines.data && lines.data.length === 0 && (
        <EmptyState
          title="No unmatched payments"
          hint="Firms upload their account statements under Statement upload in the partner portal."
        />
      )}
      <div className="space-y-3">
        {lines.data?.map((l) => (
          <PaymentCard key={l.id} line={l} />
        ))}
      </div>
      <OutsidePayments />
    </div>
  );
}

function PaymentCard({ line: l }: { line: UnmatchedPayment }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-gray-200 bg-white">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full flex-col gap-2 px-4 py-3 text-left sm:flex-row sm:items-center sm:gap-4"
      >
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium text-gray-900">
            {eur(l.amount)} · {formatDate(l.valueDate)}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-600">
            {l.reference || '(no reference)'}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-500">
            {l.firm?.name ?? 'Unknown firm'} · {l.fileName} · line {l.lineNo}
          </p>
        </div>
        <StatusDot tone="wait">{l.matchReasonText ?? 'Needs a case'}</StatusDot>
      </button>
      {open && <PaymentDetail line={l} />}
    </div>
  );
}

function PaymentDetail({ line: l }: { line: UnmatchedPayment }) {
  const can = useCan();
  const qc = useQueryClient();
  const refresh = () =>
    qc.invalidateQueries({ queryKey: UNMATCHED_PAYMENTS_KEY });
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const [dismissNote, setDismissNote] = useState('');
  const search = useQuery({
    queryKey: ['admin-payment-cases', l.id, q],
    queryFn: () => searchPaymentCases(l.id, q),
    enabled: q.trim().length >= 2,
  });
  const assign = useMutation<
    void,
    Error & { response?: { data?: { error?: string } } },
    { claimId: string; confirmation?: AssignConfirmation }
  >({
    mutationFn: (v) =>
      assignPayment(l.id, v.claimId, note.trim(), v.confirmation),
    onSuccess: refresh,
  });
  const [reason, setReason] = useState('');
  const question = assign.isError ? assignQuestion(assign.error) : null;
  const confirm = (more: AssignConfirmation) =>
    assign.variables &&
    assign.mutate({
      claimId: assign.variables.claimId,
      confirmation: { ...assign.variables.confirmation, ...more },
    });
  const dismiss = useMutation({
    mutationFn: () => dismissPayment(l.id, dismissNote.trim()),
    onSuccess: refresh,
  });

  const pick = (c: ReconciliationCase) => (
    <li
      key={c.claimId}
      className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <Link
        href={`/claims/${c.claimId}`}
        target="_blank"
        className="break-words text-sm text-brand-dark hover:underline"
      >
        {caseLabel(c)}
      </Link>
      <Button
        size="sm"
        variant="primary"
        disabled={assign.isPending}
        onClick={() => {
          setReason('');
          assign.mutate({ claimId: c.claimId });
        }}
      >
        Assign {eur(l.amount)} to this case
      </Button>
    </li>
  );

  return (
    <div className="space-y-4 border-t border-gray-100 px-4 py-4">
      {l.payer && (
        <p className="text-sm text-gray-700">
          <span className="text-gray-500">Payer:</span> {l.payer}
        </p>
      )}
      {l.resolutionNote && (
        <p className="break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {l.resolutionNote}
        </p>
      )}
      {l.firmSuggestion && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span className="font-medium">The firm suggests:</span>{' '}
          {l.firmSuggestion}
        </p>
      )}

      {l.bookedBefore && !can('money.reassign') ? (
        <ManagerOnly
          capability="money.reassign"
          text="This credit was booked before and came back when its release was cancelled. Only a manager can assign or dismiss it."
        >
          {null}
        </ManagerOnly>
      ) : (
        <>
          <section className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
              Assign to a case
            </h3>
            {l.suggestions.length > 0 && (
              <div>
                <p className="text-xs text-gray-500">
                  Cases that fit the reference
                </p>
                <ul className="divide-y divide-gray-100">
                  {l.suggestions.map(pick)}
                </ul>
              </div>
            )}
            <Field
              label={`Search ${l.firm?.name ?? 'the firm'}'s cases`}
              htmlFor={`q-${l.id}`}
            >
              <input
                id={`q-${l.id}`}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Name, VSNR or Aktenzeichen"
                className={inputClass}
              />
            </Field>
            {search.data && (
              <ul className="divide-y divide-gray-100">
                {search.data.length === 0 && (
                  <li className="py-2 text-sm text-gray-500">No case found.</li>
                )}
                {search.data.map(pick)}
              </ul>
            )}
            <Field label="Note (optional)" htmlFor={`note-${l.id}`}>
              <input
                id={`note-${l.id}`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. AZ in the reference, checked against the Bescheid"
                className={inputClass}
              />
            </Field>
            {question === 'second_payment_waits' && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {assign.error?.response?.data?.error}
              </p>
            )}
            {assign.isError && question !== 'second_payment_waits' && (
              <ErrorText error={assign.error} fallback="Could not assign" />
            )}
            {question === 'recorded_on_other_case' && (
              <ManagerOnly capability="money.reassign">
                <div className="space-y-2">
                  <Field
                    label="Why does this credit belong to this case?"
                    htmlFor={`moved-${l.id}`}
                  >
                    <input
                      id={`moved-${l.id}`}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. two credits on the bank statement, or typed on the wrong case"
                      className={inputClass}
                    />
                  </Field>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={reason.trim().length < 3 || assign.isPending}
                    onClick={() => {
                      confirm({
                        confirmOtherCase: true,
                        reassignmentReason: reason.trim(),
                      });
                      setReason('');
                    }}
                  >
                    I checked: assign it to this case
                  </Button>
                </div>
              </ManagerOnly>
            )}
            {question === 'funds_already_recorded' && (
              <ManagerOnly
                capability="money.approve_difference"
                text="Only a manager can book it as a second, separate payment."
              >
                <div className="space-y-2">
                  <Field
                    label="Why is this a second, separate payment?"
                    htmlFor={`separate-${l.id}`}
                  >
                    <input
                      id={`separate-${l.id}`}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. two credits on the bank statement, confirmed by the firm"
                      className={inputClass}
                    />
                  </Field>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={reason.trim().length < 3 || assign.isPending}
                    onClick={() => confirm({ separateReason: reason.trim() })}
                  >
                    Book as a second, separate payment
                  </Button>
                </div>
              </ManagerOnly>
            )}
          </section>

          <section className="space-y-2 border-t border-gray-100 pt-3">
            <Field
              label="Not a refund? Dismiss with a note"
              htmlFor={`dismiss-${l.id}`}
            >
              <input
                id={`dismiss-${l.id}`}
                value={dismissNote}
                onChange={(e) => setDismissNote(e.target.value)}
                placeholder="e.g. bank fee refund, wrong booking"
                className={inputClass}
              />
            </Field>
            <Button
              size="sm"
              variant="danger"
              disabled={!dismissNote.trim() || dismiss.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    'Dismiss this payment for good? It cannot be assigned to a case afterwards, and uploading the statement again only marks it as a duplicate. If it was a refund after all, a manager has to record the funds by hand on the case, as an additional payment if the case has one already.'
                  )
                )
                  dismiss.mutate();
              }}
            >
              Dismiss
            </Button>
            {dismiss.isError && (
              <ErrorText error={dismiss.error} fallback="Could not dismiss" />
            )}
          </section>
          <OutsideForm
            item="payment"
            id={l.id}
            onChanged={() => {
              refresh();
              qc.invalidateQueries({ queryKey: OUTSIDE_PAYMENTS_KEY });
            }}
          />
        </>
      )}
    </div>
  );
}
