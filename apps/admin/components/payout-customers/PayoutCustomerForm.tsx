'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  customerBody,
  customerProblems,
  EMPTY_CUSTOMER,
  matchGate,
  personBody,
  searchKey,
  splitName,
  type CustomerForm,
  type CustomerMatch,
  type CustomerSource,
  type FoundRecords,
} from '@/lib/payout-customer-rules';
import {
  accountInUse,
  contextKey,
  createPayoutCustomer,
  getCustomerContext,
  recordsFound,
  searchRecords,
} from '@/lib/payout-customers-api';
import { Button, ErrorText, formatDate } from '@/components/ui';
import { Check, Missing, Notice, TextField } from './fields';
import { RecordMatches } from './RecordMatches';

/**
 * "Create payout customer" (launch handover ch. 08, task 110): one form for
 * a refund decision and for a credit under Needs attention. The records on
 * file come first. Creating one sends nothing to the person.
 */
export function PayoutCustomerButton({
  source,
  useLabel,
  busy,
  onUse,
  onCreated,
}: {
  source: CustomerSource;
  /** What "use this record" does where the form stands. */
  useLabel: string;
  busy: boolean;
  onUse: (match: CustomerMatch) => void;
  onCreated: (claimId: string) => void;
}) {
  const can = useCan();
  const [open, setOpen] = useState(false);
  if (!can('cases.work')) return null;
  return (
    <section className="space-y-3 border-t border-gray-100 pt-3">
      {!open ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          Create payout customer
        </Button>
      ) : (
        <CustomerFormBody
          source={source}
          useLabel={useLabel}
          busy={busy}
          onUse={onUse}
          onCreated={(claimId) => {
            setOpen(false);
            onCreated(claimId);
          }}
          onCancel={() => setOpen(false)}
        />
      )}
    </section>
  );
}

function CustomerFormBody({
  source,
  useLabel,
  busy,
  onUse,
  onCreated,
  onCancel,
}: {
  source: CustomerSource;
  useLabel: string;
  busy: boolean;
  onUse: (match: CustomerMatch) => void;
  onCreated: (claimId: string) => void;
  onCancel: () => void;
}) {
  const can = useCan();
  const uid = 'letterId' in source ? source.letterId : source.lineId;
  const context = useQuery({
    queryKey: contextKey(source),
    queryFn: () => getCustomerContext(source),
    // It says whether a customer was created from this item already.
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const [form, setForm] = useState<CustomerForm>(EMPTY_CUSTOMER);
  const [filled, setFilled] = useState(false);
  const [another, setAnother] = useState(false);
  const [found, setFound] = useState<{
    key: string;
    records: FoundRecords;
  } | null>(null);
  const [matchReason, setMatchReason] = useState('');
  const [accountReason, setAccountReason] = useState('');

  const prefill = context.data?.prefill;
  useEffect(() => {
    if (!prefill || filled) return;
    setFilled(true);
    setForm((f) => ({
      ...f,
      ...splitName(prefill.name),
      vsnr: prefill.vsnr ?? '',
      az: prefill.az ?? '',
    }));
  }, [prefill, filled]);

  const key = searchKey(form);
  const search = useMutation({
    mutationFn: async () => ({
      key,
      records: await searchRecords(personBody(form)!),
    }),
    onSuccess: setFound,
  });
  const create = useMutation({
    mutationFn: (account: { userId: string; reason: string } | null) =>
      createPayoutCustomer(
        customerBody(form, source, found!.records, matchReason, account)!
      ),
    onSuccess: (r) => onCreated(r.claimId),
    onError: (error) => {
      const records = recordsFound(error);
      if (records) setFound({ key, records });
    },
  });

  if (context.isError)
    return (
      <>
        <ErrorText error={context.error} fallback="Could not open the form" />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Close
        </Button>
      </>
    );
  if (!context.data) return <p className="text-sm text-gray-500">Loading…</p>;
  const existing = context.data.existing;
  if (existing && !another)
    return (
      <div className="space-y-2">
        <p className="text-sm text-gray-700">
          This item was used already, for{' '}
          <Link
            href={`/claims/${existing.claimId}`}
            target="_blank"
            className="text-brand-dark hover:underline"
          >
            {existing.name || 'a customer without a name'}
          </Link>
          .{' '}
          {existing.free
            ? 'A manager has taken it back from that case since.'
            : 'If that is the wrong person and a payment was booked there, a manager takes it back on that case first.'}
        </p>
        <Button
          size="sm"
          variant="primary"
          onClick={() => onCreated(existing.claimId)}
        >
          Continue with that customer
        </Button>{' '}
        {existing.free && (
          <Button size="sm" onClick={() => setAnother(true)}>
            Create a customer for another person
          </Button>
        )}
      </div>
    );

  const set = (more: Partial<CustomerForm>) => {
    create.reset();
    setForm((f) => ({ ...f, ...more }));
  };
  const text = (
    k: {
      [K in keyof CustomerForm]: CustomerForm[K] extends string ? K : never;
    }[keyof CustomerForm],
    label: string,
    more: {
      hint?: string;
      type?: 'email' | 'date';
      disabled?: boolean;
      placeholder?: string;
    } = {}
  ) => (
    <TextField
      id={`pc-${k}-${uid}`}
      label={label}
      value={form[k]}
      onChange={(v) => set({ [k]: v })}
      {...more}
    />
  );

  const current = found?.key === key ? found.records : null;
  const gate = current && matchGate(current, can('money.approve_difference'));
  const problems = customerProblems(form);
  const account = create.isError ? accountInUse(create.error) : null;
  const mayCreate =
    (gate === 'free' ||
      (gate === 'reason' && matchReason.trim().length >= 3)) &&
    !problems.length &&
    !create.isPending;

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">
        For a mandate from before the platform whose money or decision has
        arrived. It creates the account and one case for the payout; nothing is
        sent. A mandate of an outside agency (ITC, Ball Touch Sports) stays
        outside: use “Handled outside platform”.
      </p>

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-gray-900">1. The person</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          {text('firstName', 'First name')}
          {text('lastName', 'Last name')}
          {text('email', 'E-mail address', { type: 'email' })}
          {text('vsnr', 'Insurance number, if known')}
          {text('az', 'Aktenzeichen of the law firm', {
            hint: 'Not required here; the client can sign only once it is on the case.',
          })}
          {text('mandateRef', 'Reference of the old mandate, if any')}
        </div>
        <Check
          checked={form.survivor}
          onChange={(survivor) => set({ survivor })}
        >
          The payout goes to a survivor. The insured person is somebody else.
        </Check>
        {form.survivor && (
          <div className="grid gap-3 sm:grid-cols-2">
            {text('insuredFirstName', 'First name of the insured person')}
            {text('insuredLastName', 'Last name of the insured person')}
          </div>
        )}
        <Button
          size="sm"
          variant={current ? 'secondary' : 'primary'}
          disabled={!personBody(form) || search.isPending}
          onClick={() => {
            create.reset();
            search.mutate();
          }}
        >
          {found && !current
            ? 'Search the records again'
            : 'Search the records'}
        </Button>
        {search.isError && (
          <ErrorText error={search.error} fallback="Could not search" />
        )}
        {current && (
          <RecordMatches
            found={current}
            useLabel={useLabel}
            busy={busy}
            onUse={onUse}
          />
        )}
        {gate === 'manager' && (
          <p className="text-sm text-gray-700">
            Use the case above. Only a manager can create a second record for
            the same mandate.
          </p>
        )}
        {gate === 'reason' && (
          <TextField
            id={`pc-reason-${uid}`}
            label="Why is none of these records this mandate?"
            value={matchReason}
            onChange={setMatchReason}
            placeholder="e.g. another person: other date of birth in the decision"
          />
        )}
      </div>

      {(gate === 'free' || gate === 'reason') && (
        <>
          <div className="space-y-3 border-t border-gray-100 pt-3">
            <h4 className="text-sm font-medium text-gray-900">
              2. Name and address for the invoice
            </h4>
            <div className="grid gap-3 sm:grid-cols-2">
              {text('line1', 'Street and house number')}
              {text('line2', 'Address line 2, if any')}
              {text('postalCode', 'Postal code')}
              {text('city', 'City')}
              {text('country', 'Country', { placeholder: 'e.g. Australia' })}
            </div>
            <Check
              checked={form.billingConfirmed}
              onChange={(billingConfirmed) => set({ billingConfirmed })}
            >
              I checked that the invoice goes to{' '}
              {`${form.firstName} ${form.lastName}`.trim() || 'this person'} at
              this address.
            </Check>
          </div>

          <div className="space-y-3 border-t border-gray-100 pt-3">
            <h4 className="text-sm font-medium text-gray-900">
              3. For the statistics
            </h4>
            <div className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  [
                    'submissionDate',
                    'First application sent on',
                    'submissionUnknown',
                  ],
                  [
                    'citizenship',
                    'Citizenship (country)',
                    'citizenshipUnknown',
                  ],
                  ['residence', 'Country of residence', 'residenceUnknown'],
                ] as const
              ).map(([k, label, unknown]) => (
                <div key={k} className="space-y-1">
                  {text(k, label, {
                    disabled: form[unknown],
                    ...(k === 'submissionDate' ? { type: 'date' } : {}),
                  })}
                  <Check
                    checked={form[unknown]}
                    onChange={(v) => set({ [unknown]: v })}
                  >
                    Not known
                  </Check>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {account && (
        <Notice>
          <div className="space-y-2">
            <p>
              This e-mail address has an account already:{' '}
              {account.name || 'no name'}, since {formatDate(account.createdAt)}
              . Use it only when you know that it is the same person.
            </p>
            <TextField
              id={`pc-account-${uid}`}
              label="How do you know that it is the same person?"
              value={accountReason}
              onChange={setAccountReason}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={accountReason.trim().length < 3 || !mayCreate}
              onClick={() =>
                create.mutate({
                  userId: account.userId,
                  reason: accountReason,
                })
              }
            >
              Create the case in this account
            </Button>
          </div>
        </Notice>
      )}
      {create.isError && !account && (
        <ErrorText error={create.error} fallback="Could not create" />
      )}
      {(gate === 'free' || gate === 'reason') && <Missing items={problems} />}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={!mayCreate || !!account}
          onClick={() => create.mutate(null)}
        >
          {create.isPending ? 'Creating…' : 'Create payout customer'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
