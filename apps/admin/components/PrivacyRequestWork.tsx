'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  PRIVACY_KEY,
  actOnRequest,
  getLinkedRecords,
  getPrivacyRequest,
  patchPrivacyRequest,
  type IdentityStatus,
  type PrivacyRequestDetail,
  type RequestAction,
  type RequestOutcome,
  type RequestStatus,
} from '@/lib/privacy-api';
import {
  IDENTITY_STATUSES,
  REQUEST_CHANNELS,
  REQUEST_KINDS,
  REQUEST_OUTCOMES,
  REQUEST_STATUSES,
  friendReferralText,
  requestState,
  workForm,
  workPatch,
  type WorkForm,
} from '@/lib/privacy-rules';
import {
  Options,
  RequestHistory,
  nameOf,
  todayBerlin,
  useRefreshPrivacy,
} from '@/components/PrivacyRequestsCard';
import {
  Button,
  ErrorText,
  Fact,
  FactGroup,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/** One request with everything a manager does on it. Records only. */
export function PrivacyRequestWork({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const request = useQuery({
    queryKey: [...PRIVACY_KEY, 'request', id],
    queryFn: () => getPrivacyRequest(id),
  });
  return (
    <section className="space-y-5 rounded-lg border border-gray-200 bg-white p-4">
      <Button size="sm" variant="ghost" onClick={onClose}>
        ← Back to the list
      </Button>
      {request.data ? (
        <Work key={id} request={request.data} />
      ) : request.isError ? (
        <ErrorText
          error={request.error}
          fallback="Could not load the privacy request"
        />
      ) : (
        <Spinner />
      )}
    </section>
  );
}

function Work({ request: r }: { request: PrivacyRequestDetail }) {
  const refresh = useRefreshPrivacy();
  const done = r.status === 'completed';
  const [form, setForm] = useState<WorkForm>(() => workForm(r));
  const set = (patch: Partial<WorkForm>) =>
    setForm((f) => ({ ...f, ...patch }));
  const patch = workPatch(form, r);
  const changed = Object.keys(patch).length > 0;

  const update = useMutation({
    mutationFn: (body: object) => patchPrivacyRequest(r.id, body),
    onSuccess: refresh,
  });
  const act = useMutation({
    mutationFn: ({ action, body }: { action: RequestAction; body: object }) =>
      actOnRequest(r.id, action, body),
    onSuccess: refresh,
  });
  const run = (action: RequestAction, body: object) =>
    act.mutate({ action, body });
  const busy = update.isPending || act.isPending;
  const state = requestState(r);
  const id = (field: string) => `privacy-${r.id}-${field}`;
  const area = (field: keyof WorkForm, label: string, hint?: string) => (
    <Field label={label} htmlFor={id(field)} hint={hint}>
      <textarea
        id={id(field)}
        rows={3}
        maxLength={5000}
        disabled={done}
        className={inputClass}
        value={form[field]}
        onChange={(e) => set({ [field]: e.target.value })}
      />
    </Field>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="text-base font-semibold text-gray-900">
          {REQUEST_KINDS[r.kind]}: {r.person.name ?? r.person.email}
        </h2>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>

      <FactGroup title="Request">
        <Fact label="E-mail address" value={r.person.email} />
        <Fact
          label="Received"
          value={`${formatDate(r.receivedOn)}, ${REQUEST_CHANNELS[r.receivedVia]}`}
        />
        <Fact label="Answer due" value={formatDate(r.responseDueOn)} />
        <Fact label="Owner" value={nameOf(r.owner)} />
        <Fact
          label="Recorded"
          value={`${nameOf(r.createdBy)}, ${formatDate(r.createdAt, true)}`}
        />
        {r.completedAt && (
          <Fact label="Completed" value={formatDate(r.completedAt, true)} />
        )}
      </FactGroup>

      <Records id={r.id} />

      {!done && (
        <Field label="Status" htmlFor={id('status')}>
          <select
            id={id('status')}
            className={`${inputClass} max-w-xs`}
            value={r.status}
            disabled={busy}
            onChange={(e) =>
              update.mutate({ status: e.target.value as RequestStatus })
            }
          >
            <Options
              of={{
                new: REQUEST_STATUSES.new,
                waiting_for_person: REQUEST_STATUSES.waiting_for_person,
                in_progress: REQUEST_STATUSES.in_progress,
              }}
            />
          </select>
        </Field>
      )}

      <Identity
        key={`${r.identity.status}${r.identity.at}`}
        request={r}
        busy={busy}
        onSave={(body) => run('identity', body)}
      />

      {!done && (
        <DueDate
          key={r.responseDueOn}
          current={r.responseDueOn}
          busy={busy}
          onSave={(body) => run('response-due', body)}
        />
      )}

      {r.kind === 'deletion' && (
        <Authorisation
          request={r}
          busy={busy}
          onSave={(note) => run('authorise-deletion', { note })}
        />
      )}

      <form
        className="space-y-3 border-t border-gray-200 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate(patch);
        }}
      >
        {area('actionTaken', 'What was done')}
        {area('exceptions', 'Exceptions, with the reason')}
        {area('outstandingWork', 'Outstanding work')}
        {area('completionEvidence', 'Evidence that it was done')}
        {area(
          'responseText',
          'Answer to the person',
          'Answer by e-mail or letter yourself and keep the text here. The platform sends nothing.'
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Answered on" htmlFor={id('sent')}>
            <input
              id={id('sent')}
              type="date"
              max={todayBerlin()}
              disabled={done}
              className={inputClass}
              value={form.responseSentOn}
              onChange={(e) => set({ responseSentOn: e.target.value })}
            />
          </Field>
          <Field label="Answered by" htmlFor={id('channel')}>
            <select
              id={id('channel')}
              disabled={done}
              className={inputClass}
              value={form.responseChannel}
              onChange={(e) => set({ responseChannel: e.target.value })}
            >
              <option value="">Choose</option>
              <Options of={REQUEST_CHANNELS} />
            </select>
          </Field>
        </div>
        {!done && (
          <Button type="submit" disabled={busy || !changed}>
            Save
          </Button>
        )}
      </form>

      <Finish
        key={r.status}
        done={done}
        busy={busy}
        unsaved={changed}
        onComplete={(outcome) => run('complete', { outcome })}
        onReopen={(reason) => run('reopen', { reason })}
      />
      {(update.isError || act.isError) && (
        <ErrorText
          error={act.error ?? update.error}
          fallback="Could not save"
        />
      )}

      <RequestHistory request={r} />
    </div>
  );
}

function Records({ id }: { id: string }) {
  const records = useQuery({
    queryKey: [...PRIVACY_KEY, 'records', id],
    queryFn: () => getLinkedRecords(id),
  });
  const d = records.data;
  if (!d)
    return records.isError ? (
      <ErrorText error={records.error} fallback="Could not load the records" />
    ) : (
      <Spinner />
    );
  return (
    <FactGroup title="What there is about this person">
      <Fact
        label="Claims"
        value={
          d.claims.length
            ? d.claims.map((c) => (
                <Link
                  key={c.id}
                  href={`/claims/${c.id}`}
                  className="mr-3 text-brand-dark hover:underline"
                >
                  {c.name} ({c.product}, {c.status ?? 'draft'})
                </Link>
              ))
            : 'None'
        }
        wide
      />
      <Fact
        label="Enquiries"
        value={
          d.enquiries.length
            ? d.enquiries.map((l) => (
                <Link
                  key={l.id}
                  href={`/eligibility-leads?lead=${l.id}`}
                  className="mr-3 text-brand-dark hover:underline"
                >
                  {formatDate(l.createdAt)}
                </Link>
              ))
            : 'None'
        }
        wide
      />
      <Fact label="Documents" value={String(d.counts.documents)} />
      <Fact
        label="Letters and contacts"
        value={String(d.counts.correspondence)}
      />
      <Fact label="Invoices" value={String(d.counts.invoices)} />
      <Fact
        label={`Friend referrals (${d.counts.friendReferrals})`}
        value={
          [
            d.friendCode && `personal code ${d.friendCode}`,
            ...d.friendReferrals.map((r) =>
              friendReferralText(r, formatDate(r.introducedAt))
            ),
          ]
            .filter(Boolean)
            .join('; ') || 'None'
        }
        wide
      />
      <Fact
        label="Other companies with data"
        value={
          d.processors.length
            ? d.processors.map((p) => `${p.name} (${p.why})`).join('; ')
            : 'None found in the records'
        }
        wide
      />
    </FactGroup>
  );
}

function Identity({
  request: r,
  busy,
  onSave,
}: {
  request: PrivacyRequestDetail;
  busy: boolean;
  onSave: (body: { status: IdentityStatus; note: string }) => void;
}) {
  const [status, setStatus] = useState(r.identity.status);
  const [note, setNote] = useState(r.identity.note ?? '');
  const done = r.status === 'completed';
  return (
    <form
      className="space-y-3 border-t border-gray-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ status, note: note.trim() });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Identity check" htmlFor={`identity-${r.id}`}>
          <select
            id={`identity-${r.id}`}
            disabled={done}
            className={inputClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as IdentityStatus)}
          >
            <Options of={IDENTITY_STATUSES} />
          </select>
        </Field>
        <Field label="How it was checked" htmlFor={`identity-note-${r.id}`}>
          <input
            id={`identity-note-${r.id}`}
            maxLength={1000}
            disabled={done}
            required={status !== 'pending'}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </div>
      {r.identity.at && (
        <p className="text-xs text-gray-500">
          {nameOf(r.identity.by)}, {formatDate(r.identity.at, true)}
        </p>
      )}
      {!done && (
        <Button size="sm" type="submit" disabled={busy}>
          Save identity check
        </Button>
      )}
    </form>
  );
}

function DueDate({
  current,
  busy,
  onSave,
}: {
  current: string;
  busy: boolean;
  onSave: (body: { responseDueOn: string; reason: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(current);
  const [reason, setReason] = useState('');
  if (!open)
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Change the date the answer is due
      </Button>
    );
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ responseDueOn: date, reason: reason.trim() });
      }}
    >
      <Field label="Answer due" htmlFor="privacy-due">
        <input
          id="privacy-due"
          type="date"
          required
          className={inputClass}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <Field label="Reason" htmlFor="privacy-due-reason">
        <input
          id="privacy-due-reason"
          required
          maxLength={1000}
          className={inputClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Button
        type="submit"
        disabled={busy || !reason.trim() || date === current}
      >
        Save date
      </Button>
      <Button variant="ghost" type="button" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

function Authorisation({
  request: r,
  busy,
  onSave,
}: {
  request: PrivacyRequestDetail;
  busy: boolean;
  onSave: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const a = r.deletionAuthorised;
  return (
    <div className="space-y-2 border-t border-gray-200 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        Authorisation of the deletion
      </h3>
      {a ? (
        <p className="whitespace-pre-wrap break-words text-sm text-gray-900">
          {a.note}{' '}
          <span className="text-xs text-gray-500">
            ({nameOf(a.by)}, {formatDate(a.at, true)})
          </span>
        </p>
      ) : r.status === 'completed' ? (
        <p className="text-sm text-gray-500">Not given.</p>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(note.trim());
          }}
        >
          <Field
            label="What may be deleted, and what is kept"
            htmlFor={`authorise-${r.id}`}
            hint="Records your decision. The platform deletes nothing. The identity check comes first."
          >
            <textarea
              id={`authorise-${r.id}`}
              rows={2}
              maxLength={5000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button size="sm" type="submit" disabled={busy || !note.trim()}>
            Record authorisation
          </Button>
        </form>
      )}
    </div>
  );
}

function Finish({
  done,
  busy,
  unsaved,
  onComplete,
  onReopen,
}: {
  done: boolean;
  busy: boolean;
  unsaved: boolean;
  onComplete: (outcome: RequestOutcome) => void;
  onReopen: (reason: string) => void;
}) {
  const [outcome, setOutcome] = useState<RequestOutcome | ''>('');
  const [reason, setReason] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-t border-gray-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (done) onReopen(reason.trim());
        else if (outcome) onComplete(outcome);
      }}
    >
      {done ? (
        <Field label="Why it is opened again" htmlFor="privacy-reopen">
          <input
            id="privacy-reopen"
            required
            maxLength={1000}
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      ) : (
        <Field
          label="Result"
          htmlFor="privacy-outcome"
          hint={unsaved ? 'Save your entries above first.' : undefined}
        >
          <select
            id="privacy-outcome"
            required
            className={inputClass}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as RequestOutcome)}
          >
            <option value="">Choose</option>
            <Options of={REQUEST_OUTCOMES} />
          </select>
        </Field>
      )}
      <Button
        variant={done ? 'secondary' : 'primary'}
        type="submit"
        disabled={busy || (done ? !reason.trim() : !outcome || unsaved)}
      >
        {done ? 'Reopen' : 'Complete request'}
      </Button>
    </form>
  );
}
