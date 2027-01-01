'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import {
  PRIVACY_KEY,
  actOnRequest,
  createPrivacyRequest,
  getClaimRetention,
  getPrivacyRequest,
  getRequestsOf,
  placeHold,
  recordClosure,
  releaseHold,
  withdrawClosure,
  type ClosureKind,
  type HoldKind,
  type HoldView,
  type PrivacyRequestDetail,
  type PrivacyRequestView,
  type RequestChannel,
  type RequestKind,
} from '@/lib/privacy-api';
import {
  CLOSURE_KINDS,
  HOLD_KINDS,
  REQUEST_CHANNELS,
  REQUEST_KINDS,
  eventText,
  requestState,
} from '@/lib/privacy-rules';
import type { TaskPerson } from '@/lib/staff-tasks-api';
import { ClaimProtection } from '@/components/ClaimProtection';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { useCan } from '@/contexts/AuthContext';

export const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Nobody';
export const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

/** A request opens, moves and closes its staff task. */
export function useRefreshPrivacy() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: PRIVACY_KEY });
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
  };
}

export function Options({ of }: { of: Record<string, string> }) {
  return (
    <>
      {Object.entries(of).map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </>
  );
}

/**
 * Claim page and enquiry: privacy requests of the person. Staff record them
 * and add notes, also on closed claims; managers work on them on the page
 * "Privacy requests". Managers also record here what the retention rules
 * need: the actual end of the contract, and holds.
 */
export function PrivacyRequestsCard({
  record,
  recordId,
  wrap,
}: {
  record: 'claim' | 'lead';
  recordId: string;
  wrap: (body: ReactNode, action?: ReactNode) => ReactNode;
}) {
  const can = useCan();
  const requests = useQuery({
    queryKey: [...PRIVACY_KEY, record, recordId],
    queryFn: () => getRequestsOf(record, recordId),
  });
  const [creating, setCreating] = useState(false);
  return wrap(
    <div className="space-y-3">
      {creating && (
        <CreatePrivacyRequest
          subject={
            record === 'claim' ? { claimId: recordId } : { leadId: recordId }
          }
          onClose={() => setCreating(false)}
          onSaved={() => setCreating(false)}
        />
      )}
      {requests.isLoading ? (
        <Spinner />
      ) : !requests.data ? (
        <ErrorText
          error={requests.error}
          fallback="Could not load the privacy requests"
        />
      ) : requests.data.length ? (
        <ul className="divide-y divide-gray-100">
          {requests.data.map((r) => (
            <RequestRow key={r.id} request={r} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500">
          No privacy requests. Record one when the person asks for deletion,
          access, a correction or withdraws a consent.
        </p>
      )}
      {record === 'claim' && can('privacy.manage') && (
        <ClaimRetentionFields claimId={recordId} />
      )}
    </div>,
    !creating && (
      <Button size="sm" onClick={() => setCreating(true)}>
        <Plus className="h-3.5 w-3.5" />
        Create privacy request
      </Button>
    )
  );
}

function RequestRow({ request: r }: { request: PrivacyRequestView }) {
  const can = useCan();
  const [open, setOpen] = useState(false);
  const detail = useQuery({
    queryKey: [...PRIVACY_KEY, 'request', r.id],
    queryFn: () => getPrivacyRequest(r.id),
    enabled: open,
  });
  const state = requestState(r);
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-900">
            {REQUEST_KINDS[r.kind]}
          </p>
          <p className="text-xs text-gray-500">
            Received {formatDate(r.receivedOn)} ·{' '}
            {r.status === 'completed'
              ? `completed ${formatDate(r.completedAt)}`
              : `answer due ${formatDate(r.responseDueOn)}`}{' '}
            · Owner: {nameOf(r.owner)}
          </p>
        </div>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide history' : 'History and notes'}
        </Button>
        {can('privacy.manage') && (
          <Link
            href={`/privacy-requests?request=${r.id}`}
            className="self-center text-xs font-medium text-brand-dark hover:underline"
          >
            Open request
          </Link>
        )}
      </div>
      {open &&
        (detail.data ? (
          <RequestHistory request={detail.data} />
        ) : detail.isError ? (
          <ErrorText error={detail.error} fallback="Could not load" />
        ) : (
          <Spinner />
        ))}
    </li>
  );
}

/** What happened, and a note; also once the request is completed. */
export function RequestHistory({
  request: r,
}: {
  request: PrivacyRequestDetail;
}) {
  const refresh = useRefreshPrivacy();
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => actOnRequest(r.id, 'notes', { note: note.trim() }),
    onSuccess: () => {
      setNote('');
      refresh();
    },
  });
  return (
    <div className="space-y-3 rounded-md bg-gray-50 px-3 py-2">
      {r.detail && (
        <p className="whitespace-pre-wrap break-words text-sm text-gray-900">
          {r.detail}
        </p>
      )}
      <ol className="space-y-1">
        {r.events.map((e) => (
          <li key={e.id} className="text-sm text-gray-800">
            <span className="text-xs text-gray-500">
              {formatDate(e.at, true)} · {nameOf(e.by)} ·{' '}
            </span>
            <span className="whitespace-pre-wrap break-words">
              {eventText(e)}
            </span>
          </li>
        ))}
      </ol>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label="Note"
          htmlFor={`privacy-note-${r.id}`}
          hint="What was said, by phone or in writing. Nothing is sent."
        >
          <textarea
            id={`privacy-note-${r.id}`}
            rows={2}
            maxLength={5000}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <Button
          size="sm"
          type="submit"
          disabled={save.isPending || !note.trim()}
        >
          Add note
        </Button>
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not save" />
        )}
      </form>
    </div>
  );
}

/** Without a subject: for someone without an account or a claim. */
export function CreatePrivacyRequest({
  subject,
  onClose,
  onSaved,
}: {
  subject?: { claimId: string } | { leadId: string };
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const refresh = useRefreshPrivacy();
  // One id per opened form: a second click cannot create a second request.
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    kind: '' as RequestKind | '',
    receivedOn: todayBerlin(),
    receivedVia: 'email' as RequestChannel,
    personName: '',
    personEmail: '',
    detail: '',
  });
  const set = (patch: Partial<typeof form>) =>
    setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: () =>
      createPrivacyRequest({
        ...form,
        ...subject,
        kind: form.kind as RequestKind,
        requestId,
      }),
    onSuccess: (r) => {
      refresh();
      onSaved(r.id);
    },
  });
  const id = (field: string) => `privacy-new-${field}`;
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!subject && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor={id('name')}>
            <input
              id={id('name')}
              maxLength={255}
              className={inputClass}
              value={form.personName}
              onChange={(e) => set({ personName: e.target.value })}
            />
          </Field>
          <Field label="E-mail address" htmlFor={id('email')}>
            <input
              id={id('email')}
              type="email"
              maxLength={255}
              className={inputClass}
              value={form.personEmail}
              onChange={(e) => set({ personEmail: e.target.value })}
            />
          </Field>
        </div>
      )}
      <Field label="What the person asks for" htmlFor={id('kind')}>
        <select
          id={id('kind')}
          required
          className={inputClass}
          value={form.kind}
          onChange={(e) => set({ kind: e.target.value as RequestKind })}
        >
          <option value="">Choose</option>
          <Options of={REQUEST_KINDS} />
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Received on" htmlFor={id('on')}>
          <input
            id={id('on')}
            type="date"
            required
            max={todayBerlin()}
            className={inputClass}
            value={form.receivedOn}
            onChange={(e) => set({ receivedOn: e.target.value })}
          />
        </Field>
        <Field label="Received by" htmlFor={id('via')}>
          <select
            id={id('via')}
            className={inputClass}
            value={form.receivedVia}
            onChange={(e) =>
              set({ receivedVia: e.target.value as RequestChannel })
            }
          >
            <Options of={REQUEST_CHANNELS} />
          </select>
        </Field>
      </div>
      <Field
        label="Details (optional)"
        htmlFor={id('detail')}
        hint="A manager gets a task. Nothing is sent, ended or deleted."
      >
        <textarea
          id={id('detail')}
          rows={3}
          maxLength={5000}
          className={inputClass}
          value={form.detail}
          onChange={(e) => set({ detail: e.target.value })}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          variant="primary"
          type="submit"
          disabled={
            save.isPending ||
            !form.kind ||
            (!subject && !form.personName.trim() && !form.personEmail.trim())
          }
        >
          {save.isPending ? 'Saving…' : 'Create privacy request'}
        </Button>
        <Button variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}

function ClaimRetentionFields({ claimId }: { claimId: string }) {
  const refresh = useRefreshPrivacy();
  const [form, setForm] = useState<'end' | 'withdraw' | 'hold' | null>(null);
  const [kind, setKind] = useState('');
  const [text, setText] = useState('');
  const [closedOn, setClosedOn] = useState('');
  const facts = useQuery({
    queryKey: [...PRIVACY_KEY, 'claim-retention', claimId],
    queryFn: () => getClaimRetention(claimId),
  });
  const newest = facts.data?.closures[0];
  const open = (next: typeof form) => {
    setForm(next);
    setKind('');
    setText('');
    setClosedOn('');
  };
  const save = useMutation<unknown>({
    mutationFn: () =>
      form === 'withdraw'
        ? withdrawClosure(newest!.id, text.trim())
        : form === 'end'
          ? recordClosure(claimId, {
              kind: kind as ClosureKind,
              closedOn,
              evidence: text.trim(),
            })
          : placeHold({
              subject: { type: 'claim', id: claimId },
              kind: kind as HoldKind,
              reason: text.trim(),
            }),
    onSuccess: () => {
      open(null);
      refresh();
    },
  });
  if (!facts.data)
    return facts.isError ? (
      <ErrorText error={facts.error} fallback="Could not load the dates" />
    ) : null;
  const end = newest && !newest.withdrawn ? newest : null;
  const earlier = facts.data.closures.filter((c) => c !== end);
  const holds = facts.data.holds.filter((h) => !h.released);
  const id = (field: string) => `retention-${claimId}-${field}`;
  return (
    <div className="space-y-2 border-t border-gray-200 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        For the retention rules
      </h3>
      <p className="text-sm text-gray-800">
        {end
          ? `Contract ended ${formatDate(end.closedOn)}: ${CLOSURE_KINDS[end.kind]}`
          : 'The actual end of the contract is not recorded.'}
      </p>
      {end && (
        <p className="whitespace-pre-wrap break-words text-xs text-gray-500">
          {end.evidence} · {nameOf(end.by)}, {formatDate(end.at, true)}
        </p>
      )}
      {facts.data.problem && (
        <p role="alert" className="text-sm text-red-700">
          This entry does not count. {facts.data.problem}
        </p>
      )}
      {earlier.map((c) => (
        <p key={c.id} className="break-words text-xs text-gray-500">
          Earlier entry: {formatDate(c.closedOn)}, {CLOSURE_KINDS[c.kind]}
          {c.withdrawn &&
            `. Withdrawn by ${nameOf(c.withdrawn.by)}, ${formatDate(c.withdrawn.at, true)}: ${c.withdrawn.reason}`}
        </p>
      ))}
      {holds.map((h) => (
        <HoldRow key={h.id} hold={h} />
      ))}
      <ClaimProtection claimId={claimId} facts={facts.data} />
      {!form ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => open('end')}>
            Record end of contract
          </Button>
          {end && (
            <Button size="sm" onClick={() => open('withdraw')}>
              Withdraw this entry
            </Button>
          )}
          <Button size="sm" onClick={() => open('hold')}>
            Place hold
          </Button>
        </div>
      ) : (
        <form
          className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {form !== 'withdraw' && (
            <Field
              label={form === 'end' ? 'How it ended' : 'Reason for the hold'}
              htmlFor={id('kind')}
            >
              <select
                id={id('kind')}
                required
                className={inputClass}
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="">Choose</option>
                <Options of={form === 'end' ? CLOSURE_KINDS : HOLD_KINDS} />
              </select>
            </Field>
          )}
          {form === 'end' && (
            <Field
              label="Ended on"
              htmlFor={id('on')}
              hint="The day it really ended, not the date of a letter. The claim itself does not change."
            >
              <input
                id={id('on')}
                type="date"
                required
                max={todayBerlin()}
                className={inputClass}
                value={closedOn}
                onChange={(e) => setClosedOn(e.target.value)}
              />
            </Field>
          )}
          <Field
            label={
              form === 'end'
                ? 'What shows it'
                : form === 'withdraw'
                  ? 'Why the entry is withdrawn'
                  : 'Details'
            }
            htmlFor={id('text')}
          >
            <textarea
              id={id('text')}
              rows={2}
              required
              maxLength={1000}
              className={inputClass}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              variant="primary"
              type="submit"
              disabled={
                save.isPending || (form !== 'withdraw' && !kind) || !text.trim()
              }
            >
              Save
            </Button>
            <Button variant="ghost" type="button" onClick={() => open(null)}>
              Cancel
            </Button>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
    </div>
  );
}

/** A hold with the button that ends it; managers only. */
export function HoldRow({
  hold: h,
  subject,
}: {
  hold: HoldView;
  subject?: ReactNode;
}) {
  const refresh = useRefreshPrivacy();
  const [ending, setEnding] = useState(false);
  const [reason, setReason] = useState('');
  const release = useMutation({
    mutationFn: () => releaseHold(h.id, reason.trim()),
    onSuccess: refresh,
  });
  return (
    <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p className="break-words">
        {subject}
        Hold: {HOLD_KINDS[h.kind]}. {h.reason}{' '}
        <span className="text-xs">
          ({nameOf(h.placedBy)}, {formatDate(h.placedAt)})
        </span>
      </p>
      {ending ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            release.mutate();
          }}
        >
          <input
            aria-label="Why the hold ends"
            placeholder="Why the hold ends"
            required
            maxLength={1000}
            className={`${inputClass} max-w-sm`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            size="sm"
            type="submit"
            disabled={release.isPending || !reason.trim()}
          >
            End hold
          </Button>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => setEnding(false)}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <Button size="sm" onClick={() => setEnding(true)}>
          End hold
        </Button>
      )}
      {release.isError && (
        <ErrorText error={release.error} fallback="Could not save" />
      )}
    </div>
  );
}
