'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getClaimRejections,
  getLetterRejection,
  markDuplicate,
  notARejection,
  recordRejection,
  saveDeadline,
  saveDisposition,
  type ClaimRejections,
  type Rejection,
  type RejectionPermissions,
} from '@/lib/rejections-api';
import {
  ACTIONS_OF,
  DEADLINE_TEXT,
  DISPOSITION_LABELS,
  NEXT_ACTION_LABELS,
  REASON_LABELS,
  dispositionBody,
  lateFiling,
  recordBody,
  type Disposition,
  type NextAction,
  type RecordForm as RecordValues,
  type RejectionReason,
} from '@/lib/rejection-rules';
import type { TaskPerson } from '@/lib/staff-tasks-api';
import { ObjectionPanel } from '@/components/ObjectionPanel';
import { RejectionMessageEditor } from '@/components/RejectionMessageEditor';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Former staff member';
const TONES = {
  red: 'bg-red-50 text-red-800',
  amber: 'bg-amber-50 text-amber-900',
  neutral: 'bg-gray-50 text-gray-700',
};

/** After a change: the record, the letters, the tasks and the claim. */
function useRefresh(onChanged?: () => void) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      predicate: ({ queryKey: [key] }) =>
        typeof key === 'string' &&
        /^(admin-(claim|letter|rejection|client)|staff-)/.test(key),
    });
    onChanged?.();
  };
}

const claimKey = (claimId: string) => ['admin-rejections', 'claim', claimId];

/**
 * Claim page (GPR): a rejection by the pension office. Managers record it,
 * enter the objection deadline and decide on it; the case manager sends the
 * explanation (backend services/drv-rejections).
 */
export function RejectionCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: claimKey(claimId),
    queryFn: () => getClaimRejections(claimId),
  });
  const [recording, setRecording] = useState(false);
  const [letterId, setLetterId] = useState('');
  const refresh = useRefresh(onChanged);
  if (query.isLoading) return wrap(<Spinner />);
  const data = query.data;
  if (!data)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load rejections" />
    );
  const { rejections, letters, allowed } = data;
  const close = () => {
    setRecording(false);
    setLetterId('');
  };
  return wrap(
    <div className="space-y-4">
      {recording && (
        <div className="space-y-3 rounded-md bg-gray-50 p-3">
          <Field label="Letter with the decision" htmlFor="rejection-letter">
            <select
              id="rejection-letter"
              className={inputClass}
              value={letterId}
              onChange={(e) => setLetterId(e.target.value)}
            >
              <option value="">Choose…</option>
              {letters.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.fileName} · {formatDate(l.receivedOn)}
                </option>
              ))}
            </select>
          </Field>
          {letterId ? (
            <RecordForm
              key={letterId}
              letterId={letterId}
              data={data}
              existing={null}
              onSaved={() => {
                close();
                refresh();
              }}
              onClose={close}
            />
          ) : (
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {rejections.map((r) => (
        <RejectionItem
          key={r.id}
          rejection={r}
          data={data}
          allowed={allowed}
          onChanged={refresh}
        />
      ))}
      {!rejections.length && !recording && (
        <p className="text-sm text-gray-500">
          No rejection by the pension office.
          {allowed.decide && !letters.length
            ? ' To record one, add the letter first.'
            : ''}
        </p>
      )}
    </div>,
    allowed.decide && letters.length > 0 && !recording && (
      <Button size="sm" onClick={() => setRecording(true)}>
        Record DRV rejection
      </Button>
    )
  );
}

/**
 * The same on the letters page, for one letter: also before it is filed to
 * a claim, when only the objection deadline can be entered.
 */
export function LetterRejectionPanel({
  letterId,
  reads,
  onChanged,
}: {
  letterId: string;
  /** The letter was read as a rejection. */
  reads: boolean;
  onChanged: () => void;
}) {
  const query = useQuery({
    queryKey: ['admin-rejections', 'letter', letterId],
    queryFn: () => getLetterRejection(letterId),
  });
  const claimId = query.data?.claimId ?? null;
  const claim = useQuery({
    queryKey: claimKey(claimId ?? ''),
    queryFn: () => getClaimRejections(claimId!),
    enabled: !!claimId,
    // Other services have no rejections; the panel then stays away.
    retry: false,
  });
  const [recording, setRecording] = useState(false);
  const refresh = useRefresh(onChanged);
  if (!query.data)
    return query.isError && reads ? (
      <ErrorText error={query.error} fallback="Could not load the rejection" />
    ) : null;
  const { rejection, allowed } = query.data;
  if (rejection)
    return (
      <RejectionItem
        rejection={rejection}
        data={claim.data ?? null}
        allowed={allowed}
        onChanged={refresh}
      />
    );
  if (!allowed.decide)
    return reads ? (
      <p className="text-sm text-gray-600">A manager records this rejection.</p>
    ) : null;
  if (!claim.data) return null;
  return recording ? (
    <RecordForm
      letterId={letterId}
      data={claim.data}
      existing={null}
      onSaved={() => {
        setRecording(false);
        refresh();
      }}
      onClose={() => setRecording(false)}
    />
  ) : (
    <Button size="sm" onClick={() => setRecording(true)}>
      Record DRV rejection
    </Button>
  );
}

type OpenForm = 'record' | 'deadline' | 'decide' | 'none' | 'duplicate';

function RejectionItem({
  rejection: r,
  data,
  allowed,
  onChanged,
}: {
  rejection: Rejection;
  /** Null: the letter has no claim yet. */
  data: ClaimRejections | null;
  allowed: RejectionPermissions;
  onChanged: () => void;
}) {
  const [form, setForm] = useState<OpenForm | null>(null);
  // Kept here: the editor starts afresh with every version of the draft.
  const [problems, setProblems] = useState<string[]>([]);
  const saved = () => {
    setForm(null);
    onChanged();
  };
  const props = { rejection: r, onSaved: saved, onClose: () => setForm(null) };
  const alert = DEADLINE_TEXT[r.deadline.alert];
  const recordForm = form === 'record' && data && r.letter && (
    <RecordForm
      letterId={r.letter.id}
      data={data}
      existing={r}
      onSaved={saved}
      onClose={() => setForm(null)}
    />
  );
  // Recorded on the same claim: this letter may be another copy of one.
  const recorded = (data?.rejections ?? []).filter(
    (x) => x.state === 'recorded' && x.id !== r.id
  );
  const duplicateForm = form === 'duplicate' && (
    <DuplicateForm {...props} recorded={recorded} />
  );
  const duplicateButton = recorded.length > 0 && (
    <Button size="sm" variant="ghost" onClick={() => setForm('duplicate')}>
      Duplicate of a recorded decision
    </Button>
  );
  if (r.state === 'dismissed') {
    const name = r.letter?.fileName ?? 'A letter';
    const first = r.duplicateOf && recorded.find((x) => x.id === r.duplicateOf);
    return (
      <div className="space-y-2">
        <p className="break-words text-sm text-gray-600">
          {r.duplicateOf ? (
            <>
              {name}: duplicate of the recorded decision
              {first && first.letter && (
                <>
                  {' '}
                  <Link
                    href={`/letters?letter=${first.letter.id}`}
                    className="font-medium text-brand-dark hover:underline"
                  >
                    {first.letter.fileName}
                  </Link>
                </>
              )}
            </>
          ) : (
            `${name} is no rejection: ${r.dismissedReason}`
          )}
        </p>
        {recordForm}
        {duplicateForm}
        {!form && allowed.decide && r.claimId && data && r.letter && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setForm('record')}>
              Record it as a rejection after all
            </Button>
            {!r.duplicateOf && duplicateButton}
          </div>
        )}
      </div>
    );
  }
  const told = !!r.message?.sent.some((m) => m.status === 'sent');
  const draft = r.message?.draft;
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <p className="text-sm font-medium text-gray-900">
        {r.state === 'possible'
          ? 'Possible rejection: a manager checks it now'
          : `Rejected by pension office: ${REASON_LABELS[r.reason!]}`}
      </p>
      {r.letter && (
        <p className="break-words text-xs text-gray-500">
          <Link
            href={`/letters?letter=${r.letter.id}`}
            className="font-medium text-brand-dark hover:underline"
          >
            {r.letter.fileName}
          </Link>{' '}
          · received {formatDate(r.letter.receivedOn)}
        </p>
      )}
      <div
        role="status"
        className={`rounded-md px-3 py-2 text-sm ${TONES[alert.tone]}`}
      >
        <p className="font-medium">
          Objection deadline:{' '}
          {r.deadline.objectionDeadline
            ? formatDate(r.deadline.objectionDeadline)
            : 'unknown'}
        </p>
        <p>
          {alert.text}
          {r.deadline.verifiedAt
            ? ` · entered by ${nameOf(r.deadline.verifiedBy)}, ${formatDate(r.deadline.verifiedAt)}`
            : ''}
        </p>
        {r.disposition && (
          <p>
            {DISPOSITION_LABELS[r.disposition.value]}
            {r.disposition.filedOn
              ? `, filed on ${formatDate(r.disposition.filedOn)}`
              : ''}
            {r.disposition.reason ? `: ${r.disposition.reason}` : ''} ·{' '}
            {nameOf(r.disposition.by)}
            {r.disposition.evidenceUrl && (
              <>
                {' · '}
                <a
                  href={r.disposition.evidenceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline"
                >
                  Open proof
                </a>
              </>
            )}
          </p>
        )}
        {r.disposition?.late && (
          <p className="font-medium text-red-700">
            {lateFiling(r.disposition.filedOn, r.deadline)}
          </p>
        )}
      </div>
      {r.state === 'recorded' && <Facts rejection={r} />}
      {recordForm}
      {duplicateForm}
      {form === 'deadline' && <DeadlineForm {...props} />}
      {form === 'decide' && <DispositionForm {...props} data={data} />}
      {form === 'none' && <DismissForm {...props} told={told} />}
      {!form && allowed.decide && (
        <div className="flex flex-wrap gap-2">
          {data && r.letter && (
            <Button
              size="sm"
              variant={r.state === 'possible' ? 'primary' : 'secondary'}
              onClick={() => setForm('record')}
            >
              {r.state === 'possible'
                ? 'Record DRV rejection'
                : 'Change the record'}
            </Button>
          )}
          <Button size="sm" onClick={() => setForm('deadline')}>
            Enter objection deadline
          </Button>
          {r.state === 'recorded' && (
            <Button size="sm" onClick={() => setForm('decide')}>
              Decide on an objection
            </Button>
          )}
          {r.state === 'possible' && duplicateButton}
          <Button size="sm" variant="ghost" onClick={() => setForm('none')}>
            {told ? 'Take back this wrong entry' : 'Not a rejection'}
          </Button>
        </div>
      )}
      {!r.claimId && r.state === 'possible' && (
        <p className="text-sm text-gray-600">
          File the letter to a claim to record the rejection. The deadline can
          be entered now.
        </p>
      )}
      {r.state === 'recorded' && (
        <ObjectionPanel rejectionId={r.id} onChanged={onChanged} />
      )}
      {r.message && (
        <RejectionMessageEditor
          key={draft ? `${draft.id}:${draft.version}` : 'none'}
          rejection={r}
          message={r.message}
          allowed={allowed.send}
          problems={problems}
          onProblems={setProblems}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function Facts({ rejection: r }: { rejection: Rejection }) {
  const withRef = (value: string, reference: string | null) =>
    reference ? `${value} · ${reference}` : value;
  const rows: [string, string | null][] = [
    ['Decision', withRef(formatDate(r.decisionDate!), r.officeReference)],
    [
      'Application',
      withRef(`filed ${formatDate(r.filedOn!)}`, r.filingReference),
    ],
    ['Office wrote', r.reasonNote],
    ['Next step', NEXT_ACTION_LABELS[r.nextAction!]],
    ['Note', r.nextActionNote],
    ['New application', r.resubmitFrom && `from ${formatDate(r.resubmitFrom)}`],
    ['Client has to send', r.neededFromClient],
    ['Who and when', `${nameOf(r.owner)}, ${formatDate(r.nextDate!)}`],
    [
      'Recorded by',
      `${nameOf(r.recordedBy)}${r.recordedAt ? `, ${formatDate(r.recordedAt)}` : ''}`,
    ],
  ];
  return (
    <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-sm">
      {rows
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-gray-500">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function Shell({
  label,
  ready,
  danger,
  save,
  onSaved,
  onClose,
  children,
}: {
  label: string;
  ready: boolean;
  danger?: boolean;
  save: () => Promise<unknown>;
  onSaved: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const mutation = useMutation({ mutationFn: save, onSuccess: onSaved });
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !mutation.isPending) mutation.mutate();
      }}
    >
      {children}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={danger ? 'danger' : 'primary'}
          disabled={!ready || mutation.isPending}
        >
          {mutation.isPending ? 'Saving…' : label}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {mutation.isError && (
        <ErrorText error={mutation.error} fallback="Could not save" />
      )}
    </form>
  );
}

function RecordForm({
  letterId,
  data,
  existing: r,
  onSaved,
  onClose,
}: {
  letterId: string;
  data: ClaimRejections;
  existing: Rejection | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [f, setForm] = useState<RecordValues>({
    decisionDate: r?.decisionDate ?? '',
    officeReference: r?.officeReference ?? '',
    filedOn: r?.filedOn ?? data.filing.filedOn ?? '',
    filingReference: r?.filingReference ?? data.filing.reference ?? '',
    reason: r?.reason ?? '',
    reasonNote: r?.reasonNote ?? '',
    nextAction: r?.nextAction ?? '',
    nextActionNote: r?.nextActionNote ?? '',
    ownerId: r?.owner?.id ?? '',
    nextDate: r?.nextDate ?? '',
    resubmitFrom: r?.resubmitFrom ?? '',
    neededFromClient: r?.neededFromClient ?? '',
    approveClosing: false,
  });
  const set = (values: Partial<RecordValues>) =>
    setForm((now) => ({ ...now, ...values }));
  const id = (name: string) => `rejection-${letterId}-${name}`;
  const today = todayBerlin();
  const body = recordBody(f, r?.version ?? null, today);
  const input = (
    name: keyof RecordValues,
    label: string,
    more: React.InputHTMLAttributes<HTMLInputElement> = {},
    hint?: string
  ) => (
    <Field label={label} htmlFor={id(name)} hint={hint}>
      <input
        id={id(name)}
        value={String(f[name])}
        onChange={(e) => set({ [name]: e.target.value })}
        className={inputClass}
        {...more}
      />
    </Field>
  );
  const area = (name: keyof RecordValues, label: string, hint?: string) => (
    <Field label={label} htmlFor={id(name)} hint={hint}>
      <textarea
        id={id(name)}
        rows={2}
        value={String(f[name])}
        onChange={(e) => set({ [name]: e.target.value })}
        className={inputClass}
      />
    </Field>
  );
  return (
    <Shell
      label="Save rejection"
      ready={!!body}
      save={() => recordRejection(letterId, body!)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {input('decisionDate', 'Date of the decision', {
          type: 'date',
          max: today,
        })}
        {input('officeReference', 'Reference on the decision', {
          maxLength: 200,
        })}
        {input(
          'filedOn',
          'Application filed on',
          { type: 'date', max: today },
          'Check the suggested date.'
        )}
        {input('filingReference', 'Reference of the application', {
          maxLength: 200,
        })}
      </div>
      <Field label="Reason in the decision" htmlFor={id('reason')}>
        <select
          id={id('reason')}
          className={inputClass}
          value={f.reason}
          onChange={(e) => {
            const reason = e.target.value as RejectionReason | '';
            set({
              reason,
              nextAction: reason ? ACTIONS_OF[reason][0] : '',
              approveClosing: false,
            });
          }}
        >
          <option value="">Choose…</option>
          {Object.entries(REASON_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {area('reasonNote', 'What the pension office wrote (internal)')}
      {f.reason && (
        <Field label="Next step" htmlFor={id('nextAction')}>
          <select
            id={id('nextAction')}
            className={inputClass}
            value={f.nextAction}
            onChange={(e) =>
              set({
                nextAction: e.target.value as NextAction,
                approveClosing: false,
              })
            }
          >
            {ACTIONS_OF[f.reason].map((key) => (
              <option key={key} value={key}>
                {NEXT_ACTION_LABELS[key]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {f.nextAction === 'schedule_resubmission' &&
        input(
          'resubmitFrom',
          'Checked earliest date for the new application',
          { type: 'date', min: today },
          'The client reads this date.'
        )}
      {f.nextAction === 'request_evidence' &&
        area(
          'neededFromClient',
          'What the client has to send',
          'The client reads this text.'
        )}
      {area('nextActionNote', 'Note on the next step (internal)')}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Who does it" htmlFor={id('ownerId')}>
          <select
            id={id('ownerId')}
            className={inputClass}
            value={f.ownerId}
            onChange={(e) => set({ ownerId: e.target.value })}
          >
            <option value="">Choose…</option>
            {data.owners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name ?? p.email}
              </option>
            ))}
          </select>
        </Field>
        {input('nextDate', 'Date of the next step', {
          type: 'date',
          min: today,
        })}
      </div>
      {f.nextAction === 'explain_close' && (
        <label className="flex items-start gap-2 text-sm text-gray-900">
          <input
            type="checkbox"
            checked={f.approveClosing}
            onChange={(e) => set({ approveClosing: e.target.checked })}
            className="mt-0.5"
          />
          Close the claim when the explanation is sent to the client
        </label>
      )}
      <p className="text-xs text-gray-500">
        Routine updates and calls stop. The client is told only when a case
        manager sends the message. The objection deadline stays open until you
        decide on it.
      </p>
    </Shell>
  );
}

interface FormProps {
  rejection: Rejection;
  onSaved: () => void;
  onClose: () => void;
}

function DeadlineForm({ rejection: r, onSaved, onClose }: FormProps) {
  const [notified, setNotified] = useState(r.deadline.notificationDate ?? '');
  const [deadline, setDeadline] = useState(r.deadline.objectionDeadline ?? '');
  const cleared = !notified && !deadline;
  return (
    <Shell
      label={cleared ? 'Mark as unknown again' : 'Save checked dates'}
      ready={
        cleared ? !!r.deadline.objectionDeadline : !!notified && !!deadline
      }
      save={() =>
        saveDeadline(r.id, {
          version: r.version,
          notificationDate: notified || null,
          objectionDeadline: deadline || null,
        })
      }
      onSaved={onSaved}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Notification date (checked)" htmlFor={`notified-${r.id}`}>
          <input
            id={`notified-${r.id}`}
            type="date"
            max={todayBerlin()}
            value={notified}
            onChange={(e) => setNotified(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field
          label="Objection deadline (checked)"
          htmlFor={`objection-${r.id}`}
        >
          <input
            id={`objection-${r.id}`}
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <p className="text-xs text-gray-500">
        Read both dates from the decision and the proof of when it arrived. The
        platform never calculates them.
      </p>
    </Shell>
  );
}

function DispositionForm({
  rejection: r,
  data,
  onSaved,
  onClose,
}: FormProps & { data: ClaimRejections | null }) {
  const [disposition, setDisposition] = useState<Disposition>('under_review');
  const [reason, setReason] = useState('');
  const [filedOn, setFiledOn] = useState('');
  const [evidenceLetterId, setEvidenceLetterId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const today = todayBerlin();
  const body = dispositionBody(
    { disposition, reason, filedOn, evidenceLetterId, hasFile: !!file },
    r.version,
    today
  );
  const submitted = disposition === 'objection_submitted';
  return (
    <Shell
      label="Save decision"
      ready={!!body}
      save={() => saveDisposition(r.id, body!, submitted ? file : null)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <Field label="Decision" htmlFor={`disposition-${r.id}`}>
        <select
          id={`disposition-${r.id}`}
          className={inputClass}
          value={disposition}
          onChange={(e) => setDisposition(e.target.value as Disposition)}
        >
          {Object.entries(DISPOSITION_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {submitted && (
        <>
          <Field label="Filed by the law firm on" htmlFor={`filed-${r.id}`}>
            <input
              id={`filed-${r.id}`}
              type="date"
              max={today}
              value={filedOn}
              onChange={(e) => setFiledOn(e.target.value)}
              className={inputClass}
            />
          </Field>
          {lateFiling(filedOn, r.deadline) && (
            <p role="alert" className="text-sm font-medium text-red-700">
              {lateFiling(filedOn, r.deadline)}
            </p>
          )}
          <Field label="Proof: a new file" htmlFor={`proof-${r.id}`}>
            <input
              id={`proof-${r.id}`}
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="text-sm"
            />
          </Field>
          {!file && !!data?.letters.length && (
            <Field
              label="Or a letter on this claim"
              htmlFor={`proof-letter-${r.id}`}
            >
              <select
                id={`proof-letter-${r.id}`}
                className={inputClass}
                value={evidenceLetterId}
                onChange={(e) => setEvidenceLetterId(e.target.value)}
              >
                <option value="">Choose…</option>
                {data.letters.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.fileName} · {formatDate(l.receivedOn)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}
      <Field
        label={disposition === 'no_objection' ? 'Reason' : 'Note (optional)'}
        htmlFor={`disposition-reason-${r.id}`}
      >
        <textarea
          id={`disposition-reason-${r.id}`}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={inputClass}
        />
      </Field>
      <p className="text-xs text-gray-500">
        {disposition === 'under_review'
          ? 'The deadline stays watched.'
          : 'This ends the alarms for this deadline only. The claim and the next step go on.'}
      </p>
    </Shell>
  );
}

function DuplicateForm({
  rejection: r,
  recorded,
  onSaved,
  onClose,
}: FormProps & { recorded: Rejection[] }) {
  const [of, setOf] = useState(recorded.length === 1 ? recorded[0].id : '');
  return (
    <Shell
      label="Mark as duplicate"
      ready={!!of}
      save={() => markDuplicate(r.id, { version: r.version, of })}
      onSaved={onSaved}
      onClose={onClose}
    >
      <Field label="The recorded decision" htmlFor={`duplicate-${r.id}`}>
        <select
          id={`duplicate-${r.id}`}
          className={inputClass}
          value={of}
          onChange={(e) => setOf(e.target.value)}
        >
          <option value="">Choose…</option>
          {recorded.map((x) => (
            <option key={x.id} value={x.id}>
              {x.letter?.fileName ?? 'Letter'} · decision of{' '}
              {formatDate(x.decisionDate!)}
            </option>
          ))}
        </select>
      </Field>
      <p className="text-xs text-gray-500">
        Only for another copy of the same decision. It ends the alarms for this
        copy and changes nothing else.
      </p>
    </Shell>
  );
}

function DismissForm({
  rejection: r,
  told,
  onSaved,
  onClose,
}: FormProps & { told: boolean }) {
  const [reason, setReason] = useState('');
  return (
    <Shell
      label={told ? 'Take back the entry' : 'Not a rejection'}
      danger
      ready={!!reason.trim()}
      save={() =>
        notARejection(r.id, { version: r.version, reason: reason.trim() })
      }
      onSaved={onSaved}
      onClose={onClose}
    >
      <Field label="Why is it no rejection?" htmlFor={`dismiss-${r.id}`}>
        <textarea
          id={`dismiss-${r.id}`}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={inputClass}
        />
      </Field>
      <p className="text-xs text-gray-500">
        The alarms for this letter end and the letter waits for its next step
        again.
        {told &&
          ' The client was already told: their account drops the rejection, the updates go on, and a task to correct it with the client is created. No e-mail is sent.'}
      </p>
    </Shell>
  );
}
