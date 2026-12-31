'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FUNDS_KEY } from '@/lib/funds-received-api';
import { day, eur } from '@/lib/funds-received-rules';
import {
  addOldProcess,
  decideOldProcess,
  downloadOldProcessTemplate,
  getOldProcess,
  importOldProcess,
  removeOldProcess,
  type AddedEntries,
  type NewOldProcessEntry,
} from '@/lib/old-process-api';
import {
  addedText,
  canDecide,
  caseState,
  filterEntries,
  foundBy,
  paymentChoice,
  type OldProcessCase,
  type OldProcessDecision,
  type OldProcessEntry,
  type OldProcessFilter,
} from '@/lib/old-process-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const FILTERS: { key: OldProcessFilter; label: string }[] = [
  { key: 'open', label: 'Needs a decision' },
  { key: 'no_case', label: 'No case here' },
  { key: 'all', label: 'All' },
];

/**
 * Refunds the process before the platform paid or is paying. A case on the
 * list gets no booking and no payout until a manager decided.
 */
export function OldProcessTab() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'old-process'],
    queryFn: getOldProcess,
  });
  const [filter, setFilter] = useState<OldProcessFilter>('open');
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [FUNDS_KEY] });
  const entries = list.data ?? [];
  const shown = filterEntries(entries, filter);
  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-gray-600">
        Refunds that the old process paid or is still paying. A case on this
        list gets no payment booked and no payout until a manager has decided
        whether it is the same money.
      </p>
      <AddEntries onDone={refresh} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter">
        {FILTERS.map((f) => (
          <Button
            key={f.key}
            size="sm"
            aria-pressed={f.key === filter}
            className={f.key === filter ? 'ring-2 ring-brand-dark' : ''}
            onClick={() => setFilter(f.key)}
          >
            {f.label} ({filterEntries(entries, f.key).length})
          </Button>
        ))}
      </div>
      {list.isLoading && <Spinner />}
      {list.isError && (
        <ErrorText error={list.error} fallback="Could not load the list" />
      )}
      {list.data && !shown.length && (
        <EmptyState
          title={entries.length ? 'Nothing here' : 'The list is empty'}
          hint={
            entries.length
              ? 'No entry fits this filter.'
              : 'Nothing is compared with the old process until entries are added.'
          }
        />
      )}
      <ul className="divide-y divide-gray-200 border-y border-gray-200">
        {shown.map((e) => (
          <Entry key={e.id} e={e} onDone={refresh} />
        ))}
      </ul>
    </div>
  );
}

function AddEntries({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const add = useMutation({
    mutationFn: (fn: () => Promise<AddedEntries>) => fn(),
    onSuccess: () => {
      setOpen(false);
      onDone();
    },
  });
  const template = useMutation({ mutationFn: downloadOldProcessTemplate });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setOpen((o) => !o)}>
          Add an entry
        </Button>
        <label className="cursor-pointer text-sm text-brand-dark underline">
          Import a CSV file
          <input
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            disabled={add.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) add.mutate(() => importOldProcess(file));
            }}
          />
        </label>
        <Button size="sm" onClick={() => template.mutate()}>
          Download the template
        </Button>
      </div>
      <p className="max-w-3xl text-xs text-gray-500">
        The file needs the columns of the template. First and last name are
        required; VSNR and Aktenzeichen find the case most reliably. Save it as
        “CSV UTF-8”. No bank details.
      </p>
      {open && (
        <EntryForm
          busy={add.isPending}
          onSave={(entry) => add.mutate(() => addOldProcess(entry))}
        />
      )}
      {add.data && !add.isPending && !add.isError && (
        <p className="text-sm text-gray-900" role="status">
          {addedText(add.data)}
        </p>
      )}
      {add.isError && (
        <ErrorText error={add.error} fallback="Could not add the entries" />
      )}
      {template.isError && (
        <ErrorText
          error={template.error}
          fallback="Could not download the template"
        />
      )}
    </div>
  );
}

const FIELDS: { key: string; label: string; type?: string }[] = [
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'vsnr', label: 'VSNR' },
  { key: 'lawFirmRef', label: 'Aktenzeichen' },
  { key: 'amount', label: 'Amount in EUR', type: 'number' },
  { key: 'receivedOn', label: 'Received on', type: 'date' },
  { key: 'reference', label: 'Reference in the old records' },
  { key: 'note', label: 'Note' },
];

function EntryForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (entry: NewOldProcessEntry) => void;
}) {
  const [v, setV] = useState<Record<string, string>>({});
  const get = (k: string) => v[k]?.trim() || null;
  return (
    <form
      className="grid max-w-3xl gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          firstName: get('firstName') ?? '',
          lastName: get('lastName') ?? '',
          vsnr: get('vsnr'),
          lawFirmRef: get('lawFirmRef'),
          amount: get('amount') ? Number(get('amount')) : null,
          receivedOn: get('receivedOn'),
          reference: get('reference'),
          note: get('note'),
        });
      }}
    >
      {FIELDS.map((f) => (
        <Field key={f.key} label={f.label} htmlFor={`op-${f.key}`}>
          <input
            id={`op-${f.key}`}
            className={inputClass}
            type={f.type ?? 'text'}
            {...(f.type === 'number' ? { step: '0.01', min: '0.01' } : {})}
            value={v[f.key] ?? ''}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
          />
        </Field>
      ))}
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !get('firstName') || !get('lastName')}
        >
          Add
        </Button>
      </div>
    </form>
  );
}

function Entry({ e, onDone }: { e: OldProcessEntry; onDone: () => void }) {
  const remove = useMutation({
    mutationFn: (reason: string) => removeOldProcess(e.id, reason),
    onSuccess: onDone,
  });
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm">
          <p className="font-medium text-gray-900">
            {e.firstName} {e.lastName} · {eur(e.amountEur)}
          </p>
          <p className="text-xs text-gray-500">
            {[
              e.receivedOn && `received ${day(e.receivedOn)}`,
              e.vsnr && `VSNR ${e.vsnr}`,
              e.lawFirmRef && `AZ ${e.lawFirmRef}`,
              e.reference && `reference ${e.reference}`,
              `added ${formatDate(e.addedAt)}${e.addedBy ? ` by ${e.addedBy}` : ''}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {e.note && <p className="text-xs text-gray-700">{e.note}</p>}
        </div>
        <ManagerOnly
          capability="money.reassign"
          text="A manager decides or removes the entry."
        >
          <Button
            size="sm"
            disabled={remove.isPending}
            onClick={() => {
              const reason = window.prompt(
                'Remove this entry? Payouts that only wait because of it go on. Reason:'
              );
              if (reason?.trim()) remove.mutate(reason.trim());
            }}
          >
            Remove
          </Button>
        </ManagerOnly>
      </div>
      {remove.isError && (
        <ErrorText error={remove.error} fallback="Could not remove the entry" />
      )}
      {!e.cases.length && (
        <p className="text-xs text-gray-500">No case here fits this entry.</p>
      )}
      {e.cases.map((c) => (
        <CaseRow key={c.claimId} entryId={e.id} c={c} onDone={onDone} />
      ))}
    </li>
  );
}

function CaseRow({
  entryId,
  c,
  onDone,
}: {
  entryId: string;
  c: OldProcessCase;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3 text-sm">
      <p>
        <Link
          href={`/claims/${c.claimId}`}
          className="font-medium text-brand-dark underline"
        >
          {c.name}
        </Link>{' '}
        <span className="text-xs text-gray-500">({foundBy(c)})</span>
      </p>
      <p className="text-xs text-gray-700">{caseState(c)}</p>
      {c.payouts.map((p) => (
        <p key={p.releaseId} className="text-xs text-gray-700">
          Payout from {eur(p.amountEur)}, value date {day(p.valueDate)}:{' '}
          {p.sent ? 'sent' : p.stopped ? 'stopped' : 'under way'}
        </p>
      ))}
      {c.credits.map((l) => (
        <p key={l.lineId} className="text-xs text-gray-700">
          Payment of {eur(l.amountEur)}
          {l.valueDate ? `, value date ${day(l.valueDate)}` : ''}: not booked
        </p>
      ))}
      {c.decision && (
        <p className="text-xs text-gray-500">
          {formatDate(c.decision.at, true)}
          {c.decision.by ? ` · ${c.decision.by}` : ''}: {c.decision.reason}
        </p>
      )}
      <ManagerOnly
        capability="money.reassign"
        text="A manager decides whether it is the same money."
      >
        {open ? (
          <DecideForm entryId={entryId} c={c} onDone={onDone} />
        ) : (
          <Button size="sm" onClick={() => setOpen(true)}>
            {c.decision ? 'Decide again' : 'Decide'}
          </Button>
        )}
      </ManagerOnly>
    </div>
  );
}

function DecideForm({
  entryId,
  c,
  onDone,
}: {
  entryId: string;
  c: OldProcessCase;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [payment, setPayment] = useState('');
  const [nothingSent, setNothingSent] = useState(false);
  const save = useMutation({
    mutationFn: (decision: OldProcessDecision) =>
      decideOldProcess(entryId, {
        claimId: c.claimId,
        decision,
        reason: reason.trim(),
        releaseId:
          decision === 'separate' ? null : paymentChoice(payment).releaseId,
        lineId: decision === 'twice' ? paymentChoice(payment).lineId : null,
        nothingSent,
      }),
    // A refusal may have changed the payout as well.
    onSettled: onDone,
  });
  const ready = !save.isPending && reason.trim().length >= 5;
  const can = canDecide(c, payment);
  const id = `op-${entryId}-${c.claimId}`;
  return (
    <div className="space-y-3">
      <Field label="Reason" htmlFor={`${id}-reason`}>
        <input
          id={`${id}-reason`}
          className={inputClass}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {c.payouts.length + c.credits.length > 0 && (
        <>
          <Field
            label="Same money, or paid a second time: which payment?"
            htmlFor={`${id}-release`}
          >
            <select
              id={`${id}-release`}
              className={inputClass}
              value={payment}
              onChange={(e) => setPayment(e.target.value)}
            >
              <option value="">Choose</option>
              {c.payouts.map((p) => (
                <option key={p.releaseId} value={`r:${p.releaseId}`}>
                  Payout from {eur(p.amountEur)}, value date {day(p.valueDate)}
                </option>
              ))}
              {c.credits.map((l) => (
                <option key={l.lineId} value={`l:${l.lineId}`}>
                  Not booked: {eur(l.amountEur)}
                  {l.valueDate ? `, value date ${day(l.valueDate)}` : ''}
                </option>
              ))}
            </select>
          </Field>
          <label className="flex items-start gap-2 text-xs text-gray-700">
            <input
              type="checkbox"
              checked={nothingSent}
              onChange={(e) => setNothingSent(e.target.checked)}
            />
            I checked with the law firm that nothing of this payout was sent
            (needed once the client has signed).
          </label>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={!ready || !can.same}
          onClick={() => save.mutate('same')}
        >
          Same money, do not pay again
        </Button>
        <Button disabled={!ready} onClick={() => save.mutate('separate')}>
          Another payment, go on
        </Button>
        <Button
          disabled={!ready || !can.twice}
          onClick={() => save.mutate('twice')}
        >
          Paid a second time by the sender
        </Button>
      </div>
      <p className="text-xs text-gray-500">
        Paid a second time: the sender paid the refund to the old process and
        again to us. The money goes back to the sender and is never paid out.
      </p>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the decision" />
      )}
    </div>
  );
}
