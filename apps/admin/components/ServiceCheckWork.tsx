'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SERVICE_CHECKS_KEY,
  actOnCheck,
  addCheckFiles,
  getFindingDraft,
  getServiceCheck,
  showFinding,
  type CheckDetail,
  type CheckOutcome,
  type CheckScheme,
  type FindingFields,
} from '@/lib/service-checks-api';
import {
  OUTCOMES,
  SCHEMES,
  checkState,
  clientWords,
  emptyFinding,
  findingMissing,
  findingState,
  historyLine,
  mayWaitForRefund,
  refundNote,
  seenHistoryId,
  withChoice,
} from '@/lib/service-check-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/** Every list and task that shows a check. */
export function useCheckRefresh() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey: [key] }) =>
        key === SERVICE_CHECKS_KEY[0] ||
        (typeof key === 'string' && key.startsWith('staff-')),
    });
}

/** One check: the evidence, what we found, and what happens next. */
export function ServiceCheckWork({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: [...SERVICE_CHECKS_KEY, 'detail', id],
    queryFn: () => getServiceCheck(id),
  });
  const c = query.data;
  if (!c)
    return query.isError ? (
      <ErrorText error={query.error} fallback="Could not load the check" />
    ) : (
      <Spinner full />
    );
  const state = checkState(c);
  const note = refundNote(c.refund);
  const words = clientWords(c.clientSees, c.shown);
  return (
    <div className="max-w-3xl space-y-4">
      <button
        onClick={onClose}
        className="text-sm text-brand-dark hover:underline"
      >
        ← All checks
      </button>
      <Box>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-900">
              {c.client.name ?? c.client.email}
            </h2>
            <p className="text-sm text-gray-600">
              {c.employer ?? 'Employer not named'} · {SCHEMES[c.scheme]}
            </p>
          </div>
          <Link
            href={`/claims/${c.claimId}`}
            className="text-sm text-brand-dark hover:underline"
          >
            Open refund claim
          </Link>
        </div>
        <StatusDot tone={state.tone} wrap>
          {state.text}
        </StatusDot>
        <p className="text-xs text-gray-500">
          Requested {formatDate(c.requestedAt)} · Owner: {c.owner ?? 'none'}
          {c.dueDate && ` · Due ${formatDate(c.dueDate)}`}
          {c.directory &&
            ` · Employer directory: ${c.directory.schemes.length ? c.directory.schemes.join(', ') : 'no pension on file'}`}
        </p>
        {words.note && (
          <p className="text-sm font-medium text-amber-800">{words.note}</p>
        )}
        {note && (
          <p
            className={`text-sm ${note.warn ? 'font-medium text-amber-800' : 'text-gray-600'}`}
          >
            {note.text}
          </p>
        )}
        {c.closed && (
          <p className="text-sm text-gray-600">
            Closed {formatDate(c.closed.at)}: {c.closed.reason}
          </p>
        )}
      </Box>
      <Files check={c} />
      {c.findings.length > 0 && (
        <Box title="Findings">
          {c.findings.map((f) => (
            <div key={f.id} className="text-sm">
              <p className="font-medium text-gray-900">
                {f.heading}{' '}
                <span className="font-normal text-gray-500">
                  ({OUTCOMES[f.outcome]}
                  {f.needsDecision && ', waits for the refund decision'},{' '}
                  {formatDate(f.publishedAt)}, {f.publishedBy ?? '—'})
                </span>
              </p>
              <p className="whitespace-pre-line text-gray-700">{f.body}</p>
              {f.internalNote && (
                <p className="text-gray-500">Internal: {f.internalNote}</p>
              )}
              <FindingShown check={c} finding={f} />
            </div>
          ))}
        </Box>
      )}
      {!c.closed && (
        <>
          <Finding key={c.history[0]?.id} check={c} />
          {c.findings.length > 0 && <Step check={c} />}
          <Linked check={c} />
        </>
      )}
      <EmployerEmail check={c} />
      <Box title="History">
        <ul className="space-y-1 text-sm text-gray-700">
          {c.history.map((h) => (
            <li key={h.id}>
              <span className="text-gray-500">{formatDate(h.at, true)}</span>{' '}
              {historyLine(h)}
            </li>
          ))}
        </ul>
        <OneText
          check={c}
          path="notes"
          field="note"
          label="Internal note"
          button="Add note"
        />
      </Box>
      {!c.closed && (
        <Box title="Close the check">
          <p className="text-sm text-gray-600">
            {c.clientSees && c.shown && 'The client then sees “Check closed”. '}
            Close it when nothing is left to do, or when the pension has its own
            claim.
          </p>
          <OneText
            check={c}
            path="close"
            field="reason"
            label="Reason (internal)"
            button="Close check"
          />
        </Box>
      )}
    </div>
  );
}

function Box({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
      {title && (
        <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
      )}
      {children}
    </section>
  );
}

function FindingShown({
  check,
  finding,
}: {
  check: CheckDetail;
  finding: CheckDetail['findings'][number];
}) {
  const refresh = useCheckRefresh();
  const show = useMutation({
    mutationFn: () => showFinding(check.id, finding.id),
    onSuccess: refresh,
  });
  const state = findingState(check, finding);
  return (
    <div className="mt-1 space-y-1">
      <p className={finding.shownAt ? 'text-gray-500' : 'text-amber-800'}>
        {state.text}
      </p>
      {state.canShow && (
        <Button
          size="sm"
          disabled={show.isPending}
          onClick={() => show.mutate()}
        >
          {show.isPending ? 'Showing…' : 'Show to the client'}
        </Button>
      )}
      {show.isError && (
        <ErrorText error={show.error} fallback="Could not show the finding" />
      )}
    </div>
  );
}

function Files({ check }: { check: CheckDetail }) {
  const refresh = useCheckRefresh();
  const add = useMutation({
    mutationFn: (files: File[]) => addCheckFiles(check.id, files),
    onSuccess: refresh,
  });
  return (
    <Box title="Evidence">
      {check.files.length ? (
        <ul className="space-y-1 text-sm">
          {check.files.map((f) => (
            <li key={f.id}>
              {f.url ? (
                <a
                  href={f.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand-dark hover:underline"
                >
                  {f.fileName}
                </a>
              ) : (
                f.fileName
              )}{' '}
              <span className="text-gray-500">
                {formatDate(f.addedAt)}, {f.byClient ? 'client' : 'staff'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-600">
          No documents yet. See the history for what the client wrote.
        </p>
      )}
      {!check.closed && (
        <Field label="Add documents (PDF, JPG or PNG)" htmlFor="check-files">
          <input
            id="check-files"
            type="file"
            multiple
            accept=".pdf,.jpg,.jpeg,.png"
            disabled={add.isPending}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) add.mutate(files);
            }}
          />
        </Field>
      )}
      {add.isError && (
        <ErrorText error={add.error} fallback="Could not add the files" />
      )}
    </Box>
  );
}

function Finding({ check }: { check: CheckDetail }) {
  const refresh = useCheckRefresh();
  const [form, setForm] = useState<FindingFields>(() => emptyFinding(check));
  const set = (change: Partial<FindingFields>) =>
    setForm((f) => ({ ...f, ...change }));
  const draft = useMutation({
    mutationFn: () =>
      getFindingDraft(form.outcome, form.scheme, check.employer),
    onSuccess: ({ heading, body }) => set({ heading, body }),
  });
  const publish = useMutation({
    mutationFn: () =>
      actOnCheck(check.id, 'findings', {
        ...form,
        seenHistoryId: seenHistoryId(check.history),
      }),
    onSuccess: refresh,
  });
  const missing = findingMissing(form);
  return (
    <Box title="Publish a finding">
      <form
        className="space-y-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!missing) publish.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Result" htmlFor="finding-outcome">
            <select
              id="finding-outcome"
              className={inputClass}
              value={form.outcome}
              onChange={(e) =>
                setForm(
                  withChoice(form, { outcome: e.target.value as CheckOutcome })
                )
              }
            >
              {Object.entries(OUTCOMES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Pension" htmlFor="finding-scheme">
            <SchemeSelect
              id="finding-scheme"
              value={form.scheme}
              onChange={(scheme) => setForm(withChoice(form, { scheme }))}
            />
          </Field>
        </div>
        {mayWaitForRefund(form.scheme, form.outcome) && (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={form.needsDecision}
              onChange={(e) => set({ needsDecision: e.target.checked })}
            />
            The next step needs a positive refund decision
          </label>
        )}
        <Button
          type="button"
          size="sm"
          disabled={draft.isPending}
          onClick={() => draft.mutate()}
        >
          Fill in the draft text
        </Button>
        <Field label="Heading (the client reads this)" htmlFor="finding-head">
          <input
            id="finding-head"
            className={inputClass}
            maxLength={200}
            value={form.heading}
            onChange={(e) => set({ heading: e.target.value })}
          />
        </Field>
        <Field label="Text (the client reads this)" htmlFor="finding-body">
          <textarea
            id="finding-body"
            rows={5}
            className={inputClass}
            maxLength={5000}
            value={form.body}
            onChange={(e) => set({ body: e.target.value })}
          />
        </Field>
        <Field label="Internal note" htmlFor="finding-note">
          <textarea
            id="finding-note"
            rows={2}
            className={inputClass}
            value={form.internalNote}
            onChange={(e) => set({ internalNote: e.target.value })}
          />
        </Field>
        <NextAction id="finding" form={form} onChange={set} />
        {missing && <p className="text-xs text-gray-500">{missing}</p>}
        <Button
          type="submit"
          variant="primary"
          disabled={!!missing || publish.isPending}
        >
          {publish.isPending
            ? 'Publishing…'
            : clientWords(check.clientSees).publish}
        </Button>
        {(publish.isError || draft.isError) && (
          <ErrorText
            error={publish.error ?? draft.error}
            fallback="Could not save the finding"
          />
        )}
      </form>
    </Box>
  );
}

export function SchemeSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: CheckScheme;
  onChange: (scheme: CheckScheme) => void;
}) {
  return (
    <select
      id={id}
      className={inputClass}
      value={value}
      onChange={(e) => onChange(e.target.value as CheckScheme)}
    >
      {Object.entries(SCHEMES).map(([k, label]) => (
        <option key={k} value={k}>
          {label}
        </option>
      ))}
    </select>
  );
}

function NextAction({
  id,
  form,
  onChange,
}: {
  id: string;
  form: Pick<FindingFields, 'nextAction' | 'nextActionOn'>;
  onChange: (
    change: Partial<Pick<FindingFields, 'nextAction' | 'nextActionOn'>>
  ) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
      <Field label="Our next action (internal)" htmlFor={`${id}-next`}>
        <input
          id={`${id}-next`}
          className={inputClass}
          maxLength={1000}
          value={form.nextAction}
          onChange={(e) => onChange({ nextAction: e.target.value })}
        />
      </Field>
      <Field label="On" htmlFor={`${id}-next-on`}>
        <input
          id={`${id}-next-on`}
          type="date"
          className={inputClass}
          value={form.nextActionOn}
          onChange={(e) => onChange({ nextActionOn: e.target.value })}
        />
      </Field>
    </div>
  );
}

const NO_STEP = { done: '', nextAction: '', nextActionOn: '' };

function Step({ check }: { check: CheckDetail }) {
  const refresh = useCheckRefresh();
  const [form, setForm] = useState(NO_STEP);
  const save = useMutation({
    mutationFn: () => actOnCheck(check.id, 'steps', form),
    onSuccess: () => {
      setForm(NO_STEP);
      return refresh();
    },
  });
  return (
    <Box title="Record a step">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="What was done" htmlFor="step-done">
          <textarea
            id="step-done"
            rows={2}
            required
            className={inputClass}
            value={form.done}
            onChange={(e) => setForm({ ...form, done: e.target.value })}
          />
        </Field>
        <NextAction
          id="step"
          form={form}
          onChange={(change) => setForm((f) => ({ ...f, ...change }))}
        />
        <Button type="submit" size="sm" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Record step'}
        </Button>
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not record the step" />
        )}
      </form>
    </Box>
  );
}

function Linked({ check }: { check: CheckDetail }) {
  const refresh = useCheckRefresh();
  const save = useMutation({
    mutationFn: (linkedClaimId: string | null) =>
      actOnCheck(check.id, 'link', { linkedClaimId }),
    onSuccess: refresh,
  });
  if (!check.linkable.length && !check.linkedClaimId) return null;
  return (
    <Box title="Claim of this pension">
      <Field label="Linked claim" htmlFor="check-link">
        <select
          id="check-link"
          className={inputClass}
          disabled={save.isPending}
          value={check.linkedClaimId ?? ''}
          onChange={(e) => save.mutate(e.target.value || null)}
        >
          <option value="">None</option>
          {check.linkable.map((l) => (
            <option key={l.id} value={l.id}>
              {l.id.slice(0, 8)} · {l.status} · {formatDate(l.createdAt)}
            </option>
          ))}
        </select>
      </Field>
      {check.linkedClaimId && (
        <Link
          href={`/claims/${check.linkedClaimId}`}
          className="text-sm text-brand-dark hover:underline"
        >
          Open linked claim
        </Link>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not link the claim" />
      )}
    </Box>
  );
}

function EmployerEmail({ check }: { check: CheckDetail }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const { subject, body } = check.email;
  return (
    <Box title="German e-mail to the employer (draft)">
      <p className="text-sm text-gray-600">
        The platform never sends it. Copy it, fill in the blanks and check it
        first.
      </p>
      <p className="text-sm font-medium text-gray-900">{subject}</p>
      <pre className="whitespace-pre-wrap font-sans text-sm text-gray-700">
        {body}
      </pre>
      <Button
        size="sm"
        onClick={() =>
          navigator.clipboard.writeText(`${subject}\n\n${body}`).then(
            () => setCopied(true),
            () => setCopied(false)
          )
        }
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
      {copied === false && (
        <p className="text-sm text-red-700">
          Could not copy. Select the text instead.
        </p>
      )}
    </Box>
  );
}

function OneText({
  check,
  path,
  field,
  label,
  button,
}: {
  check: CheckDetail;
  path: 'notes' | 'close';
  field: string;
  label: string;
  button: string;
}) {
  const refresh = useCheckRefresh();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => actOnCheck(check.id, path, { [field]: text }),
    onSuccess: () => {
      setText('');
      return refresh();
    },
  });
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label={label} htmlFor={`check-${path}`}>
        <input
          id={`check-${path}`}
          required
          maxLength={1000}
          className={inputClass}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : button}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
