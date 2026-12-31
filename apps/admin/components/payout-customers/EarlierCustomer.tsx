'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  contextKey,
  getCustomerContext,
  releaseItem,
  type CustomerContext,
} from '@/lib/payout-customers-api';
import type { CustomerSource } from '@/lib/payout-customer-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import { Button, ErrorText } from '@/components/ui';
import { Check, TextField } from './fields';

type Earlier = NonNullable<CustomerContext['existing']>;

const CaseLink = ({ earlier }: { earlier: Earlier }) => (
  <Link
    href={`/claims/${earlier.claimId}`}
    target="_blank"
    className="text-brand-dark hover:underline"
  >
    {earlier.name || 'a customer without a name'}
  </Link>
);

/** The form's start when the decision or credit was used for a person. */
export function EarlierCustomer({
  source,
  earlier,
  onContinue,
  onAnother,
}: {
  source: CustomerSource;
  earlier: Earlier;
  onContinue: () => void;
  /** Confirmed: it belongs to somebody else. */
  onAnother: () => void;
}) {
  const qc = useQueryClient();
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState('');
  const release = useMutation({
    mutationFn: () => releaseItem(earlier.claimId, reason.trim()),
    // Refused: the state is another one now.
    onSettled: () => qc.invalidateQueries({ queryKey: contextKey(source) }),
  });
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-700">
        This item was used already, for <CaseLink earlier={earlier} />.{' '}
        {earlier.free
          ? 'It is free again: a manager took the payment back or released the item.'
          : earlier.releasable
            ? 'Nothing is booked there.'
            : 'If a payment was booked there by mistake, a manager takes it back on that case first.'}
      </p>
      <Button size="sm" variant="primary" onClick={onContinue}>
        Continue with that customer
      </Button>
      {earlier.free && (
        <div className="space-y-2">
          <Check checked={checked} onChange={setChecked}>
            I checked: it does not belong to {earlier.name || 'that customer'},
            but to another person.
          </Check>
          <Button size="sm" disabled={!checked} onClick={onAnother}>
            Create a customer for another person
          </Button>
        </div>
      )}
      {earlier.releasable && (
        <ManagerOnly
          capability="money.reassign"
          text="Entered for the wrong person? Only a manager can release it."
        >
          <div className="space-y-2">
            <TextField
              id={`release-${earlier.claimId}`}
              label="Entered for the wrong person? Reason for the release"
              value={reason}
              onChange={setReason}
              placeholder="e.g. mixed up two customers with the same amount"
              hint="Nothing is booked. The item is then free for the right person."
            />
            <Button
              size="sm"
              variant="danger"
              disabled={reason.trim().length < 3 || release.isPending}
              onClick={() => release.mutate()}
            >
              {release.isPending ? 'Releasing…' : 'Release the item'}
            </Button>
          </div>
        </ManagerOnly>
      )}
      {release.isError && (
        <ErrorText error={release.error} fallback="Could not release" />
      )}
    </div>
  );
}

/** A credit that was entered for another payout customer is booked here. */
export function ConfirmEarlierCase({
  lineId,
  busy,
  onConfirm,
}: {
  lineId: string;
  busy: boolean;
  onConfirm: (earlierCase: string) => void;
}) {
  const source = { lineId };
  const [checked, setChecked] = useState(false);
  const context = useQuery({
    queryKey: contextKey(source),
    queryFn: () => getCustomerContext(source),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  if (context.isError)
    return <ErrorText error={context.error} fallback="Could not load" />;
  const earlier = context.data?.existing;
  if (!earlier || context.isFetching)
    return <p className="text-sm text-gray-500">Loading…</p>;
  return (
    <div className="space-y-2">
      <Check checked={checked} onChange={setChecked}>
        I checked: this payment does not belong to{' '}
        <CaseLink earlier={earlier} />, but to this case.
      </Check>
      <Button
        size="sm"
        variant="danger"
        disabled={!checked || busy}
        onClick={() => onConfirm(earlier.claimId)}
      >
        Assign it to this case
      </Button>
    </div>
  );
}
