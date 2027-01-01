'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { FUNDS_KEY } from '@/lib/funds-received-api';
import { attentionLabel, day, eur } from '@/lib/funds-received-rules';
import {
  assignPayment,
  assignQuestion,
  dismissPayment,
  searchPaymentCases,
  type AssignConfirmation,
  type ReconciliationCase,
  type UnmatchedPayment,
} from '@/lib/reconciliation-api';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  inputClass,
} from '@/components/ui';
import { ManagerOnly } from '@/components/ManagerOnly';
import { DisputeDuplicate } from '@/components/funds-received/DisputeDuplicate';
import { OutsideForm } from '@/components/OutsideHandoff';
import { PayoutCustomerButton } from '@/components/payout-customers/PayoutCustomerForm';
import { ConfirmEarlierCase } from '@/components/payout-customers/EarlierCustomer';
import { TermsCheck } from '@/components/payout-customers/TermsCheck';
import { bookFirstCredit } from '@/lib/payout-customers-api';
import { matchReasons, type TermsBody } from '@/lib/payout-customer-rules';

/**
 * One credit of Needs attention: no case fits, it may be a duplicate, its
 * booking failed or was interrupted, or the row could not be read.
 * Assigning it records E1 "Funds received" on the case with the fee; the
 * GPR invoice waits for the match with the decision.
 */

const caseLabel = (c: ReconciliationCase) =>
  [c.name || 'Unnamed case', c.lawFirmRef ? `AZ ${c.lawFirmRef}` : null, c.vsnr]
    .filter(Boolean)
    .join(' · ');

export function PaymentCard({ line: l }: { line: UnmatchedPayment }) {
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
            {eur(l.amount)} · value date {day(l.valueDate)}
            {l.bookingDate && l.bookingDate !== l.valueDate && (
              <> · booked {day(l.bookingDate)}</>
            )}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-600">
            {l.reference || '(no reference)'}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-500">
            {l.firm?.name ?? 'Unknown firm'} · {l.fileName} · line {l.lineNo}
          </p>
        </div>
        <StatusDot tone={l.status === 'invalid' ? 'bad' : 'wait'}>
          {attentionLabel(l)}
        </StatusDot>
      </button>
      {open && <PaymentDetail line={l} />}
    </div>
  );
}

function PaymentDetail({ line: l }: { line: UnmatchedPayment }) {
  const can = useCan();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] });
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
    {
      claimId: string;
      note: string;
      confirmation?: AssignConfirmation;
      /** First credit of a payout customer: booked with its checked terms. */
      terms?: TermsBody;
    }
  >({
    mutationFn: (v) =>
      v.terms
        ? bookFirstCredit(l.id, v.claimId, v.note, v.terms, v.confirmation)
        : assignPayment(l.id, v.claimId, v.note, v.confirmation),
    onSuccess: refresh,
  });
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [sameEvidence, setSameEvidence] = useState('');
  const question = assign.isError ? assignQuestion(assign.error) : null;
  const confirm = (more: AssignConfirmation) =>
    assign.variables &&
    assign.mutate({
      ...assign.variables,
      confirmation: { ...assign.variables.confirmation, ...more },
    });
  /** The payout customer whose terms are to be checked for this credit. */
  const [termsFor, setTermsFor] = useState<string | null>(null);
  const start = (claimId: string, why = note.trim()) => {
    setReason('');
    setEvidence('');
    setTermsFor(null);
    assign.mutate(
      { claimId, note: why },
      {
        onError: (error) =>
          assignQuestion(error) === 'terms_check_required' &&
          setTermsFor(claimId),
      }
    );
  };
  const dismiss = useMutation({
    mutationFn: () =>
      dismissPayment(
        l.id,
        dismissNote.trim(),
        sameEvidence.trim() || undefined
      ),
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
        disabled={note.trim().length < 3 || assign.isPending}
        onClick={() => start(c.claimId)}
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
      {l.matchWhy && !l.resolutionNote && (
        <p className="break-words rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-700">
          {l.matchWhy}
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

      {l.similar.length > 0 && (
        <div className="rounded-md border border-amber-200 px-3 py-2 text-sm">
          <p className="font-medium text-gray-900">
            {l.disputed
              ? 'May be the same payment as'
              : 'A similar credit within 14 days'}
          </p>
          <ul className="mt-1 space-y-1 text-gray-700">
            {l.similar.map((s) => (
              <li key={s.lineId} className="break-words">
                {eur(s.amount)} · value date {day(s.valueDate)} · {s.fileName},
                line {s.lineNo}
                {s.payer && <> · {s.payer}</>}
                {s.case && (
                  <>
                    {' · '}
                    <Link
                      href={`/claims/${s.case.claimId}`}
                      target="_blank"
                      className="text-brand-dark hover:underline"
                    >
                      {s.case.name || 'Unnamed case'}
                    </Link>
                  </>
                )}
                <span className="block text-xs text-gray-500">
                  {[
                    s.sameAmount && 'Same amount',
                    s.sameReference && 'Same reference',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  {' · '}
                  {s.reference || '(no reference)'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {l.dispute && (
        <p className="break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span className="font-medium">Marked as disputed:</span>{' '}
          {l.dispute.reason}
        </p>
      )}

      {l.bookedBefore && !can('money.reassign') ? (
        <ManagerOnly
          capability="money.reassign"
          text="This credit was booked before and came back when its release was cancelled. Only a manager can assign or dismiss it."
        >
          {null}
        </ManagerOnly>
      ) : l.dispute && !can('money.approve_difference') ? (
        <ManagerOnly
          capability="money.approve_difference"
          text="This possible duplicate is disputed. Only a manager can assign or dismiss it."
        >
          {null}
        </ManagerOnly>
      ) : (
        <>
          {l.status === 'unmatched' && (
            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Assign to a case
              </h3>
              <Field
                label="Why does this payment belong to the case?"
                htmlFor={`note-${l.id}`}
              >
                <input
                  id={`note-${l.id}`}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. AZ in the reference, checked against the Bescheid"
                  className={inputClass}
                />
              </Field>
              {l.suggestions.length > 0 && (
                <div>
                  <p className="text-xs text-gray-500">
                    Cases this payment may belong to. Nothing is booked until
                    you assign it.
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
                    <li className="py-2 text-sm text-gray-500">
                      No case found.
                    </li>
                  )}
                  {search.data.map(pick)}
                </ul>
              )}
              {question === 'second_payment_waits' && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {assign.error?.response?.data?.error}
                </p>
              )}
              {termsFor && (
                <TermsCheck
                  key={termsFor}
                  lineId={l.id}
                  claimId={termsFor}
                  amount={l.amount}
                  noteReady={note.trim().length >= 3}
                  busy={assign.isPending}
                  onBook={(terms) => {
                    setReason('');
                    setEvidence('');
                    assign.mutate({
                      claimId: termsFor,
                      note: note.trim(),
                      terms,
                    });
                  }}
                />
              )}
              {assign.isError &&
                question !== 'second_payment_waits' &&
                question !== 'terms_check_required' && (
                  <ErrorText error={assign.error} fallback="Could not assign" />
                )}
              {question === 'credit_of_other_customer' && (
                <ConfirmEarlierCase
                  lineId={l.id}
                  busy={assign.isPending}
                  onConfirm={(earlierCase) => confirm({ earlierCase })}
                />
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
              {question === 'possible_duplicate' && (
                <div className="space-y-2">
                  <Field
                    label="What shows that these are two payments?"
                    htmlFor={`evidence-${l.id}`}
                  >
                    <input
                      id={`evidence-${l.id}`}
                      value={evidence}
                      onChange={(e) => setEvidence(e.target.value)}
                      placeholder="e.g. two decisions with different insurance numbers"
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Reason" htmlFor={`keep-${l.id}`}>
                    <input
                      id={`keep-${l.id}`}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. two customers received the same amount"
                      className={inputClass}
                    />
                  </Field>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={
                      reason.trim().length < 3 ||
                      evidence.trim().length < 3 ||
                      assign.isPending
                    }
                    onClick={() =>
                      confirm({
                        separateReason: reason.trim(),
                        duplicateEvidence: evidence.trim(),
                      })
                    }
                  >
                    Keep both payments
                  </Button>
                </div>
              )}
              {!termsFor && (
                <PayoutCustomerButton
                  source={{ lineId: l.id }}
                  useLabel={`Assign ${eur(l.amount)} to this case`}
                  busy={assign.isPending}
                  onUse={(m) => {
                    const why =
                      note.trim().length >= 3
                        ? note.trim()
                        : `Record on file: ${matchReasons(m)}`;
                    setNote(why);
                    start(m.claimId, why);
                  }}
                  onCreated={(claimId) => {
                    if (note.trim().length < 3)
                      setNote('Payout customer created from this payment');
                    setTermsFor(claimId);
                  }}
                />
              )}
            </section>
          )}

          <section className="space-y-2 border-t border-gray-100 pt-3">
            <Field
              label={
                l.status === 'invalid'
                  ? 'No incoming payment in this row? Dismiss it with a note'
                  : 'Not a refund? Dismiss with a note'
              }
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
            {l.disputed && (
              <Field
                label="What shows that it is the same payment?"
                htmlFor={`same-${l.id}`}
              >
                <input
                  id={`same-${l.id}`}
                  value={sameEvidence}
                  onChange={(e) => setSameEvidence(e.target.value)}
                  placeholder="e.g. the bank confirmed only one credit"
                  className={inputClass}
                />
              </Field>
            )}
            <Button
              size="sm"
              variant="danger"
              disabled={
                !dismissNote.trim() ||
                (l.disputed && sameEvidence.trim().length < 3) ||
                dismiss.isPending
              }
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
          {l.disputed && !l.dispute && (
            <DisputeDuplicate id={l.id} onChanged={refresh} />
          )}
          {l.status === 'unmatched' &&
            (!l.disputed || can('money.approve_difference')) && (
              <OutsideForm
                item="payment"
                id={l.id}
                onChanged={refresh}
                possibleDuplicate={l.disputed}
              />
            )}
        </>
      )}
    </div>
  );
}
