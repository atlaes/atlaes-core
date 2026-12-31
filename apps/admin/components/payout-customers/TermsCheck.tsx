'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  emptyTerms,
  termsBody,
  termsExceptions,
  termsProblems,
  type StandardTerms,
  type TermsBody,
  type TermsForm,
} from '@/lib/payout-customer-rules';
import { contextKey, getCustomerContext } from '@/lib/payout-customers-api';
import { eur } from '@/lib/funds-received-rules';
import { Button, ErrorText } from '@/components/ui';
import { Check, Missing, Notice, TextField } from './fields';

interface Props {
  lineId: string;
  claimId: string;
  amount: number | null;
  /** The reason typed on the payment is needed for the booking. */
  noteReady: boolean;
  busy: boolean;
  onBook: (terms: TermsBody) => void;
}

/**
 * The first credit of a payout customer: the terms are checked against the
 * original agreement, then saved together with the assignment and the fee.
 */
export function TermsCheck(props: Props) {
  const source = { lineId: props.lineId };
  const context = useQuery({
    queryKey: contextKey(source),
    queryFn: () => getCustomerContext(source),
    refetchOnWindowFocus: false,
  });
  if (context.isError)
    return (
      <ErrorText error={context.error} fallback="Could not load the terms" />
    );
  if (!context.data) return <p className="text-sm text-gray-500">Loading…</p>;
  return <TermsFields {...props} standard={context.data.terms} />;
}

function TermsFields({
  lineId,
  claimId,
  amount,
  noteReady,
  busy,
  onBook,
  standard,
}: Props & { standard: StandardTerms }) {
  const can = useCan();
  const [form, setForm] = useState<TermsForm>(() => emptyTerms(standard));
  const set = (more: Partial<TermsForm>) => setForm((f) => ({ ...f, ...more }));
  const exceptions = termsExceptions(form, standard);
  const managerWaits =
    exceptions.length > 0 && !can('money.approve_difference');
  const body = termsBody(form, standard);
  const id = (k: string) => `terms-${k}-${lineId}`;

  return (
    <div className="space-y-3 rounded-md border border-gray-200 px-3 py-3">
      <div>
        <h4 className="text-sm font-medium text-gray-900">
          Check the terms before the first payment
        </h4>
        <p className="text-sm text-gray-600">
          Compare them with the original agreement. The figures below are only
          the usual ones. They are fixed once the payment is booked.{' '}
          <Link
            href={`/claims/${claimId}`}
            target="_blank"
            className="text-brand-dark hover:underline"
          >
            Open the case
          </Link>
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id={id('rate')}
          label="Fee in percent, VAT included"
          value={form.ratePercent}
          onChange={(ratePercent) => set({ ratePercent })}
        />
        <TextField
          id={id('cap')}
          label="Fee cap in EUR"
          value={form.capEur}
          onChange={(capEur) => set({ capEur })}
        />
      </div>
      {!form.noAgreement && (
        <TextField
          id={id('agreement')}
          label="Where is the agreement, and what does it say?"
          value={form.agreement}
          onChange={(agreement) => set({ agreement })}
          placeholder="e.g. signed service agreement, client folder, 9.75% up to EUR 2,500"
        />
      )}
      <Check
        checked={form.noAgreement}
        onChange={(noAgreement) => set({ noAgreement })}
      >
        No agreement was found
      </Check>
      <Check
        checked={form.minimumFee}
        onChange={(minimumFee) => set({ minimumFee })}
      >
        The agreement names a minimum fee. It is not calculated: a manager sets
        the rate and the cap.
      </Check>

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium uppercase tracking-wide text-gray-500">
          Were fees charged on this mandate before?
        </legend>
        {(
          [
            ['no', 'No, I checked: nothing was charged'],
            ['yes', 'Yes'],
          ] as const
        ).map(([value, label]) => (
          <label
            key={value}
            className="flex items-center gap-2 text-sm text-gray-700"
          >
            <input
              type="radio"
              name={id('charged')}
              checked={form.charged === value}
              onChange={() => set({ charged: value })}
            />
            {label}
          </label>
        ))}
        {form.charged === 'yes' && (
          <div className="space-y-2 pl-6">
            <TextField
              id={id('prior')}
              label="Fee charged before, in EUR, without the EUR 50"
              value={form.priorFee}
              onChange={(priorFee) => set({ priorFee })}
              hint="It counts towards the cap."
            />
            <TextField
              id={id('priorNote')}
              label="Which invoice or payment shows it?"
              value={form.priorNote}
              onChange={(priorNote) => set({ priorNote })}
            />
            <Check
              checked={form.priorDeregistration}
              onChange={(priorDeregistration) => set({ priorDeregistration })}
            >
              The EUR 50 for the deregistration was charged before too
            </Check>
          </div>
        )}
      </fieldset>

      <Check
        checked={form.deregistration}
        onChange={(deregistration) => set({ deregistration })}
      >
        Charge EUR 50 for help with the deregistration. Only when it was agreed,
        is documented and is not paid yet.
      </Check>
      {form.deregistration && (
        <TextField
          id={id('dereg')}
          label="What shows that it was agreed and not paid?"
          value={form.deregistrationEvidence}
          onChange={(deregistrationEvidence) => set({ deregistrationEvidence })}
        />
      )}

      {exceptions.length > 0 && (
        <Notice>
          <p>A manager decides, because {exceptions.join(' and ')}.</p>
          {managerWaits ? (
            <p className="mt-1">
              Please ask a manager. The payment stays under Needs attention
              until then; nothing is lost.
            </p>
          ) : (
            <div className="mt-2">
              <TextField
                id={id('exception')}
                label="Decision and reason"
                value={form.exceptionReason}
                onChange={(exceptionReason) => set({ exceptionReason })}
              />
            </div>
          )}
        </Notice>
      )}

      {!managerWaits && (
        <>
          <Check
            checked={form.verified}
            onChange={(verified) => set({ verified })}
          >
            I checked these terms against the original agreement.
          </Check>
          <Missing
            items={[
              ...termsProblems(form, standard),
              ...(noteReady
                ? []
                : ['why this payment belongs to the case (above)']),
            ]}
          />
          <Button
            variant="primary"
            disabled={!body || !noteReady || busy}
            onClick={() => body && onBook(body)}
          >
            {busy ? 'Booking…' : `Fix the terms and book ${eur(amount)}`}
          </Button>
        </>
      )}
    </div>
  );
}
