'use client';

import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPayoutCustomer,
  invitePayoutCustomer,
  type Invitation,
} from '@/lib/payout-customers-api';
import { eur } from '@/lib/funds-received-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import { Button, ErrorText, formatDate, StatusDot } from '@/components/ui';
import { Check } from './fields';

/**
 * The claim page of a payout customer: where the record comes from, the
 * terms fixed with each first credit, and the one invitation. Nothing for an
 * ordinary case.
 */
export function PayoutCustomerPanel({
  claimId,
  clientName,
  onChanged,
  wrap,
}: {
  claimId: string;
  clientName: string;
  onChanged: () => void;
  wrap: (body: ReactNode) => ReactNode;
}) {
  const query = useQuery({
    queryKey: ['payout-customer', claimId],
    queryFn: () => getPayoutCustomer(claimId),
  });
  if (query.isError)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load the payout customer"
      />
    );
  const c = query.data;
  if (!c) return null;
  const facts: [string, string][] = [
    [
      'Created',
      `${formatDate(c.createdAt)}, from ${c.startedFrom === 'letter' ? 'a refund decision' : 'a payment'}`,
    ],
    ['Old mandate', c.mandateRef ?? 'no reference'],
    [
      'First application sent',
      c.originalSubmissionDate
        ? formatDate(c.originalSubmissionDate)
        : 'not known',
    ],
    ['Citizenship', c.citizenship ?? 'not known'],
    ['Residence', c.residence ?? 'not known'],
    ...(c.accountReason
      ? [['Existing account used', c.accountReason] as [string, string]]
      : []),
    ...(c.matchReason
      ? [['Not the same as other records', c.matchReason] as [string, string]]
      : []),
  ];
  return wrap(
    <div className="space-y-4 text-sm text-gray-700">
      <p>
        This person’s mandate is from before the platform. The case is only for
        the payout: no application, no reminders and no status updates.
      </p>
      <dl className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-wrap gap-x-2">
            <dt className="text-gray-500">{label}:</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {c.terms.length === 0 ? (
        <p>
          The terms are not checked yet. That happens with the first payment,
          under Funds received → Needs attention.
        </p>
      ) : (
        c.terms.map(({ id, terms: t, verifiedAt, verifiedBy }) => (
          <div key={id} className="rounded-md bg-gray-50 px-3 py-2">
            <p className="font-medium text-gray-900">
              {Math.round(t.rate * 10_000) / 100}% up to {eur(t.capEur)}
              {t.minimumFee && ' · minimum fee in the agreement'}
            </p>
            <ul className="mt-1 space-y-0.5 break-words">
              <li>Agreement: {t.agreement ?? 'none was found'}</li>
              <li>
                Charged before:{' '}
                {t.prior
                  ? `${eur(t.prior.feeEur)}${t.prior.deregistration ? ' and the EUR 50' : ''} (${t.prior.note})`
                  : 'nothing'}
              </li>
              {t.deregistration && (
                <li>EUR 50 deregistration: {t.deregistration}</li>
              )}
              {t.exceptionReason && (
                <li>Manager’s decision: {t.exceptionReason}</li>
              )}
            </ul>
            <p className="mt-1 text-xs text-gray-500">
              Checked {formatDate(verifiedAt, true)}
              {verifiedBy && ` by ${verifiedBy}`}
            </p>
          </div>
        ))
      )}
      <InvitationState
        claimId={claimId}
        clientName={clientName}
        invitation={c.invitation}
        onChanged={onChanged}
      />
    </div>
  );
}

function InvitationState({
  claimId,
  clientName,
  invitation: i,
  onChanged,
}: {
  claimId: string;
  clientName: string;
  invitation: Invitation;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const [checked, setChecked] = useState(false);
  const send = useMutation({
    mutationFn: (email: string) => invitePayoutCustomer(claimId, email),
    // Refused: the address or the state is another one now.
    onSettled: () => {
      setChecked(false);
      onChanged();
      return qc.invalidateQueries({ queryKey: ['payout-customer', claimId] });
    },
  });
  return (
    <div className="space-y-2 border-t border-gray-100 pt-3">
      <h4 className="font-medium text-gray-900">Invitation to the payout</h4>
      {i.state === 'sent' && (
        <StatusDot tone="good">
          Sent to {i.email}
          {i.sentAt && ` on ${formatDate(i.sentAt, true)}`}
        </StatusDot>
      )}
      {i.state === 'waiting' && (
        <div>
          <StatusDot tone="wait">Not possible yet</StatusDot>
          <ul className="mt-1 list-disc pl-5">
            {i.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {i.state === 'ready' && (
        <ManagerOnly
          capability="cases.work"
          text="Your role cannot send the invitation."
        >
          <div className="space-y-2">
            <p>
              Everything is ready. The invitation is sent only when you press
              the button. The client signs in with a link by e-mail and enters
              the bank details there.
            </p>
            <Check checked={checked} onChange={setChecked}>
              I checked that {clientName || 'this client'} uses {i.email}.
            </Check>
            <Button
              variant="primary"
              disabled={!checked || send.isPending}
              onClick={() => send.mutate(i.email)}
            >
              {send.isPending ? 'Sending…' : 'Send the invitation'}
            </Button>
          </div>
        </ManagerOnly>
      )}
      {send.isError && (
        <ErrorText error={send.error} fallback="Could not send" />
      )}
    </div>
  );
}
