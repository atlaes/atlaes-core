'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  decideComplaint,
  getClaimComplaints,
  recordSent,
  uploadProof,
  withdrawComplaint,
  type ClaimComplaints,
  type Complaint,
} from '@/lib/complaints-api';
import {
  CHANNEL_LABELS,
  DECISION_LABELS,
  PROOF_LABELS,
  PROOF_OF_CHANNEL,
  callChoices,
  callDateOf,
  callIsLate,
  complaintStatus,
  sentBody,
  sentProblem,
  type ComplaintChannel,
  type ComplaintDecision,
  type ProofKind,
  type SentForm,
} from '@/lib/complaint-rules';
import {
  changeTask,
  getTaskAssignees,
  type TaskPerson,
} from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const FILES = '.pdf,.jpg,.jpeg,.png';
const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Former staff member';

/**
 * Claim page (GPR): complaints to the pension office about the delay. A
 * manager decides with a reason, a person sends it outside the platform and
 * uploads the proof, and one call follows (backend services/complaints).
 */
export function ComplaintCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['admin-complaints', claimId],
    queryFn: () => getClaimComplaints(claimId),
  });
  const [deciding, setDeciding] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({
      predicate: ({ queryKey: [key] }) =>
        typeof key === 'string' &&
        /^(admin-(claim|complaint|client)|staff-|office-calls)/.test(key),
    });
    onChanged();
  };
  if (query.isLoading) return wrap(<Spinner />);
  const data = query.data;
  if (!data)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load complaints" />
    );
  const { complaints, allowed } = data;
  return wrap(
    <div className="space-y-4">
      {data.decisionDue && (
        <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">
          The pension office named no next step. A manager decides what follows.
        </p>
      )}
      {deciding && (
        <DecisionForm
          data={data}
          onClose={() => setDeciding(false)}
          onSaved={() => {
            setDeciding(false);
            refresh();
          }}
        />
      )}
      {complaints.map((c, i) => (
        <ComplaintItem
          key={c.id}
          complaint={c}
          data={data}
          current={complaints.findIndex((x) => x.status !== 'withdrawn') === i}
          onChanged={refresh}
        />
      ))}
      {!complaints.length && !deciding && (
        <p className="text-sm text-gray-500">
          No decision on a complaint yet.
          {data.reviewDue
            ? ` The six-month review is due on ${formatDate(data.reviewDue)}; a manager can decide earlier.`
            : ''}
        </p>
      )}
      {allowed.decide && data.closedBecause && (
        <p className="text-xs text-gray-500">{data.closedBecause}</p>
      )}
    </div>,
    allowed.decide && !data.closedBecause && !deciding && (
      <Button size="sm" onClick={() => setDeciding(true)}>
        Decide on a complaint
      </Button>
    )
  );
}

function DecisionForm({
  data,
  onSaved,
  onClose,
}: {
  data: ClaimComplaints;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [decision, setDecision] = useState<ComplaintDecision | ''>('');
  const [reason, setReason] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const { contacts, letters } = data.choices;
  const pick = (all: { id: string }[]) =>
    all.map((x) => x.id).filter((id) => chosen.includes(id));
  const save = useMutation({
    mutationFn: () =>
      decideComplaint(data.claimId, {
        decision: decision as ComplaintDecision,
        reason: reason.trim(),
        contactIds: pick(contacts),
        letterIds: pick(letters),
        after: data.complaints[0]?.id ?? null,
      }),
    onSuccess: onSaved,
  });
  const evidence = [
    ...contacts.map((c) => ({
      id: c.id,
      label: `${formatDate(c.date)}: ${c.outcome.slice(0, 100)}`,
    })),
    ...letters.map((l) => ({ id: l.id, label: `Letter: ${l.fileName}` })),
  ];
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <fieldset className="flex flex-wrap gap-4 text-sm text-gray-700">
        <legend className="sr-only">Decision</legend>
        {(Object.keys(DECISION_LABELS) as ComplaintDecision[]).map((d) => (
          <label key={d} className="flex items-center gap-1.5">
            <input
              type="radio"
              name="complaint-decision"
              checked={decision === d}
              onChange={() => setDecision(d)}
            />
            {DECISION_LABELS[d]}
          </label>
        ))}
      </fieldset>
      <Field
        label="Reason"
        hint="Stays in the case history. The client and callers do not see it."
      >
        <textarea
          className={inputClass}
          rows={3}
          maxLength={5000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {evidence.length > 0 && (
        <details className="text-sm text-gray-700">
          <summary className="cursor-pointer">
            Calls and letters it is based on ({chosen.length})
          </summary>
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
            {evidence.map((e) => (
              <label key={e.id} className="flex items-baseline gap-2">
                <input
                  type="checkbox"
                  checked={chosen.includes(e.id)}
                  onChange={() =>
                    setChosen((old) =>
                      old.includes(e.id)
                        ? old.filter((x) => x !== e.id)
                        : [...old, e.id]
                    )
                  }
                />
                <span className="break-words">{e.label}</span>
              </label>
            ))}
          </div>
        </details>
      )}
      <Actions
        label="Save decision"
        disabled={!decision || reason.trim().length < 3}
        pending={save.isPending}
        error={save.error}
        onClose={onClose}
      />
    </form>
  );
}

function ComplaintItem({
  complaint: c,
  data,
  current,
  onChanged,
}: {
  complaint: Complaint;
  data: ClaimComplaints;
  /** The decision that counts now. */
  current: boolean;
  onChanged: () => void;
}) {
  const [form, setForm] = useState<'sent' | 'withdraw' | 'assign' | null>(null);
  const props = {
    complaint: c,
    onClose: () => setForm(null),
    onSaved: () => {
      setForm(null);
      onChanged();
    },
  };
  const waiting = c.status === 'decided' && c.decision === 'file';
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3 text-sm text-gray-700">
      <p className="font-medium text-gray-900">
        {complaintStatus(c)}
        {c.repeat && c.decision === 'file' ? ' (repeated complaint)' : ''}
      </p>
      <p className="whitespace-pre-wrap break-words">
        {nameOf(c.decidedBy)}, {formatDate(c.decidedAt)}: {c.reason}
      </p>
      {(c.contacts.length > 0 || c.letters.length > 0) && (
        <ul className="list-disc pl-5 text-xs text-gray-500">
          {c.contacts.map((x) => (
            <li key={x.id} className="break-words">
              {formatDate(x.date)}: {x.outcome}
            </li>
          ))}
          {c.letters.map((x) => (
            <li key={x.id} className="break-words">
              Letter: {x.fileName}
            </li>
          ))}
        </ul>
      )}
      {c.sent && (
        <p>
          Sent on {formatDate(c.sent.on)} by {CHANNEL_LABELS[c.sent.channel]}
          {c.sent.office ? ` to ${c.sent.office}` : ''}
          {c.sent.officeReference
            ? `, reference ${c.sent.officeReference}`
            : ''}
          . Recorded by {nameOf(c.sent.recordedBy)}.
        </p>
      )}
      {c.proof && (
        <p>
          Proof:{' '}
          <FileLink url={c.proof.url} text={PROOF_LABELS[c.proof.kind]} />
          {c.proof.contentUrl ? (
            <>
              {' · '}
              <FileLink url={c.proof.contentUrl} text="What was submitted" />
            </>
          ) : (
            ' · What was submitted is not on file.'
          )}
        </p>
      )}
      {c.replyOn && c.call && (
        <p className="text-amber-900">
          The office wrote on {formatDate(c.replyOn)}. Read it before the call.
        </p>
      )}
      {c.call && (
        <p>
          Call the office on {formatDate(c.call.dueDate)}:{' '}
          {c.call.owner ? nameOf(c.call.owner) : 'nobody assigned'}
        </p>
      )}
      {c.callEnded && (
        <p>
          Call no longer planned since {formatDate(c.callEnded.at)}
          {c.callEnded.by ? ` (${nameOf(c.callEnded.by)})` : ''}:{' '}
          {c.callEnded.reason}
        </p>
      )}
      {c.returned && (
        <p>
          Back to a manager on {formatDate(c.returned.at)} from{' '}
          {nameOf(c.returned.by)}
          {c.returned.outcome ? `: ${c.returned.outcome}` : ''}
        </p>
      )}
      {c.withdrawn && (
        <p>
          Withdrawn by {nameOf(c.withdrawn.by)} on {formatDate(c.withdrawn.at)}:{' '}
          {c.withdrawn.reason}
        </p>
      )}
      {form === 'sent' && <SentFormView {...props} data={data} />}
      {form === 'withdraw' && <WithdrawForm {...props} />}
      {form === 'assign' && <AssignForm {...props} />}
      {!form && (
        <div className="flex flex-wrap gap-2">
          {waiting && data.allowed.record && (
            <Button size="sm" onClick={() => setForm('sent')}>
              Record that it was sent
            </Button>
          )}
          {c.call && data.allowed.record && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setForm('assign')}
            >
              Hand over the call
            </Button>
          )}
          {current && data.allowed.decide && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setForm('withdraw')}
            >
              {c.status === 'sent'
                ? 'Recorded by mistake'
                : 'Withdraw decision'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const FileLink = ({ url, text }: { url: string | null; text: string }) =>
  url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-brand-dark hover:underline"
    >
      {text}
    </a>
  ) : (
    <>{text}</>
  );

interface FormProps {
  complaint: Complaint;
  onSaved: () => void;
  onClose: () => void;
}

function SentFormView({
  complaint,
  data,
  onSaved,
  onClose,
}: FormProps & { data: ClaimComplaints }) {
  const today = todayBerlin();
  const [file, setFile] = useState<File | null>(null);
  const [content, setContent] = useState<File | null>(null);
  const [f, setF] = useState<Omit<SentForm, 'hasFile'>>({
    sentOn: today,
    channel: 'portal',
    kind: 'portal_confirmation',
    officeReference: '',
    callAfter: data.callDays,
    callOn: '',
    callReason: '',
  });
  const set = (change: Partial<SentForm>) =>
    setF((old) => ({ ...old, ...change }));
  const form: SentForm = { ...f, hasFile: !!file };
  const queryClient = useQueryClient();
  const late = callIsLate(form, data.callDays, data.lastCallDay, today);
  const problem = sentProblem(
    form,
    complaint.proof?.kind ?? null,
    today,
    late ? { manager: data.allowed.decide } : null
  );
  const save = useMutation({
    mutationFn: async () => {
      if (file) {
        await uploadProof(complaint.id, f.kind as ProofKind, file, content);
        // On file now: a second try does not need it again.
        setFile(null);
        setContent(null);
      }
      await recordSent(complaint.id, sentBody(form, data.callDays, today));
    },
    onSuccess: onSaved,
    onError: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-complaints'] }),
  });
  const call = callDateOf(form, today);
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-xs text-gray-600">
        The platform sends nothing to the pension office. Send the complaint
        yourself, then upload the proof here. The usual copy to the law firm is
        sent by hand as well, and it is no proof.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Sent on">
          <input
            type="date"
            max={today}
            className={inputClass}
            value={f.sentOn}
            onChange={(e) => set({ sentOn: e.target.value })}
          />
        </Field>
        <Field label="Sent by">
          <select
            className={inputClass}
            value={f.channel}
            onChange={(e) => {
              const channel = e.target.value as ComplaintChannel;
              set({ channel, kind: PROOF_OF_CHANNEL[channel][0] });
            }}
          >
            {Object.entries(CHANNEL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Proof that it was sent"
          hint={
            complaint.proof
              ? `On file: ${PROOF_LABELS[complaint.proof.kind]}. A new file replaces it.`
              : 'PDF, JPG or PNG, up to 10 MB'
          }
        >
          <input
            type="file"
            accept={FILES}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
        <Field label="Kind of proof">
          <select
            className={inputClass}
            value={f.kind}
            onChange={(e) => set({ kind: e.target.value as ProofKind })}
          >
            {PROOF_OF_CHANNEL[f.channel].map((k) => (
              <option key={k} value={k}>
                {PROOF_LABELS[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="What was submitted"
          hint="The text of the complaint. It is uploaded together with the proof."
        >
          <input
            type="file"
            accept={FILES}
            disabled={!file}
            onChange={(e) => setContent(e.target.files?.[0] ?? null)}
          />
        </Field>
        <Field label="Reference of the office">
          <input
            className={inputClass}
            maxLength={200}
            value={f.officeReference}
            onChange={(e) => set({ officeReference: e.target.value })}
          />
        </Field>
        <Field label="Call the office">
          <select
            className={inputClass}
            value={f.callAfter}
            onChange={(e) =>
              set({
                callAfter:
                  e.target.value === 'date' ? 'date' : Number(e.target.value),
              })
            }
          >
            {callChoices(data.callDays).map((d) => (
              <option key={d} value={d}>
                {d} days after sending
              </option>
            ))}
            <option value="date">On another date</option>
          </select>
        </Field>
        {f.callAfter === 'date' && (
          <Field label="Date of the call">
            <input
              type="date"
              min={today}
              className={inputClass}
              value={f.callOn}
              onChange={(e) => set({ callOn: e.target.value })}
            />
          </Field>
        )}
        {late && data.allowed.decide && (
          <Field label="Reason for the late call">
            <input
              className={inputClass}
              maxLength={5000}
              value={f.callReason}
              onChange={(e) => set({ callReason: e.target.value })}
            />
          </Field>
        )}
      </div>
      <p className="text-xs text-gray-600">
        {data.office ? `Office: ${data.office}. ` : ''}
        {call ? `One call is planned for ${formatDate(call)}. ` : ''}
        The update for the client is drafted; somebody checks and sends it.
      </p>
      <Actions
        label="Record as sent"
        disabled={!!problem}
        pending={save.isPending}
        error={save.error}
        hint={problem}
        onClose={onClose}
      />
    </form>
  );
}

function WithdrawForm({ complaint, onSaved, onClose }: FormProps) {
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => withdrawComplaint(complaint.id, reason.trim()),
    onSuccess: onSaved,
  });
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {complaint.status === 'sent' && (
        <p className="text-xs text-gray-600">
          The entry in the contact history, the planned call and the unsent
          draft are removed. This is not possible once the client was told.
        </p>
      )}
      <Field label="Reason">
        <input
          className={inputClass}
          maxLength={5000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Actions
        label="Withdraw"
        disabled={reason.trim().length < 3}
        pending={save.isPending}
        error={save.error}
        onClose={onClose}
      />
    </form>
  );
}

/** To a caller and back: only the call moves, not the decision. */
function AssignForm({ complaint, onSaved, onClose }: FormProps) {
  const call = complaint.call;
  const [ownerId, setOwnerId] = useState('');
  const [reason, setReason] = useState('');
  const staff = useQuery({
    queryKey: ['staff-tasks', 'assignees', 'pension_office_call'],
    queryFn: () => getTaskAssignees('pension_office_call'),
  });
  const save = useMutation({
    mutationFn: () =>
      changeTask(call!.taskId, {
        action: 'assign',
        ownerId,
        reason: reason.trim() || null,
        expectedOwnerId: call!.owner?.id ?? null,
      }),
    onSuccess: onSaved,
  });
  if (!call) return null;
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-xs text-gray-600">
        Only the call moves. The decision and the client update stay with the
        people who have them now.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Who calls">
          <select
            className={inputClass}
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
          >
            <option value="">Choose…</option>
            {(staff.data ?? [])
              .filter((p) => p.id !== call.owner?.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {nameOf(p)}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Note for them">
          <input
            className={inputClass}
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </div>
      <Actions
        label="Hand over"
        disabled={!ownerId}
        pending={save.isPending}
        error={save.error ?? staff.error}
        onClose={onClose}
      />
    </form>
  );
}

function Actions({
  label,
  disabled,
  pending,
  error,
  hint,
  onClose,
}: {
  label: string;
  disabled: boolean;
  pending: boolean;
  error: unknown;
  hint?: string | null;
  onClose: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={disabled || pending}>
          {pending ? 'Saving…' : label}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {hint && <span className="text-xs text-gray-500">{hint}</span>}
      </div>
      {!!error && <ErrorText error={error} fallback="Could not save" />}
    </>
  );
}
