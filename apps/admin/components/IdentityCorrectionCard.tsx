'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  confirmPaper,
  getIdentity,
  previewCorrection,
  saveCorrection,
  type CorrectionInput,
  type EvidenceFile,
  type IdentityCorrection,
  type IdentityPerson,
  type IdentityState,
  type SignedPaper,
} from '@/lib/identity-corrections-api';
import {
  PERSON_LABELS,
  changeLine,
  correctionInput,
  isDateField,
  newPapers,
} from '@/lib/identity-correction-form';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): correct name, birth date and passport details after the
 * client submitted, against a document on file. The affected papers and the
 * next step are shown before "Save correction". The server decides who may
 * do it and what follows (backend services/identity-corrections.ts).
 */
export function IdentityCorrectionCard({
  claimId,
  clientName,
  claimRef,
  onChanged,
  wrap,
}: {
  claimId: string;
  clientName: string;
  claimRef: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: ['admin-claim', claimId, 'identity'],
    queryFn: () => getIdentity(claimId),
  });
  const [editing, setEditing] = useState(false);
  if (query.isLoading) return wrap(<Spinner />);
  const state = query.data;
  if (!state)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load the details" />
    );
  const done = () => {
    setEditing(false);
    query.refetch();
    onChanged();
  };
  return wrap(
    <div className="space-y-4">
      {state.blocked && (
        <p className="text-sm text-gray-600">{state.blocked}</p>
      )}
      {editing ? (
        <CorrectionForm
          state={state}
          heading={`${clientName} · ${claimRef}`}
          onDone={done}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <p className="text-sm text-gray-500">
            Name, birth date and passport details as they go into the
            application. Every correction needs a document on file.
          </p>
          {state.allowed.correct && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Correct client details
            </Button>
          )}
        </>
      )}
      {state.history.length > 0 && (
        <ul className="divide-y divide-gray-100">
          {state.history.map((h) => (
            <HistoryItem
              key={h.id}
              claimId={claimId}
              correction={h}
              files={state.evidence}
              canConfirm={state.allowed.correct}
              onDone={done}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function CorrectionForm({
  state,
  heading,
  onDone,
  onCancel,
}: {
  state: IdentityState;
  heading: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [person, setPerson] = useState<IdentityPerson>('applicant');
  const [proposed, setProposed] = useState<Record<string, string>>({});
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const fields = state.persons.find((p) => p.person === person)?.fields ?? [];
  const input = correctionInput(person, fields, proposed);

  const preview = useMutation({
    mutationFn: (x: CorrectionInput) => previewCorrection(state.claimId, x),
  });
  const save = useMutation({
    mutationFn: (x: CorrectionInput) =>
      saveCorrection(state.claimId, {
        ...x,
        reason: reason.trim(),
        evidenceDocumentId: evidence,
      }),
    onSuccess: onDone,
  });
  const busy = preview.isPending || save.isPending;
  /** The shown effect belongs to the values it was asked for. */
  const edit = (field: string, value: string) => {
    preview.reset();
    save.reset();
    setProposed({ ...proposed, [field]: value });
  };
  const shown = preview.data;

  return (
    <form
      className="space-y-4 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!input || busy) return;
        if (!shown) preview.mutate(input);
        else if (evidence && reason.trim()) save.mutate(input);
      }}
    >
      <p className="break-words text-sm font-medium text-gray-900">{heading}</p>
      {state.persons.length > 1 && (
        <Field label="Whose details?" htmlFor="identity-person">
          <select
            id="identity-person"
            value={person}
            onChange={(e) => {
              preview.reset();
              setProposed({});
              setPerson(e.target.value as IdentityPerson);
            }}
            className={inputClass}
          >
            {state.persons.map((p) => (
              <option key={p.person} value={p.person}>
                {PERSON_LABELS[p.person]}
              </option>
            ))}
          </select>
        </Field>
      )}
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <Field
            key={f.field}
            label={f.label}
            hint={`Now: ${f.value ?? 'empty'}`}
            htmlFor={`identity-${f.field}`}
          >
            <input
              id={`identity-${f.field}`}
              type={isDateField(f.field) ? 'date' : 'text'}
              autoComplete="off"
              value={proposed[f.field] ?? f.value ?? ''}
              onChange={(e) => edit(f.field, e.target.value)}
              className={inputClass}
            />
          </Field>
        ))}
      </fieldset>
      <Field label="Supporting document" htmlFor="identity-evidence">
        <FileSelect
          id="identity-evidence"
          files={state.evidence}
          value={evidence}
          onChange={setEvidence}
        />
      </Field>
      <Field label="Reason" htmlFor="identity-reason">
        <textarea
          id="identity-reason"
          rows={2}
          maxLength={5000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={inputClass}
        />
      </Field>

      {shown && (
        <div
          role="status"
          className="space-y-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900"
        >
          <ul className="break-words font-medium">
            {shown.changes.map((c) => (
              <li key={c.field}>{changeLine(c)}</li>
            ))}
          </ul>
          {shown.rebuilt.length > 0 && (
            <p>Built again: {shown.rebuilt.join(', ')}</p>
          )}
          {shown.signed.length > 0 && (
            <p>
              Signed with the old details, a new one is needed:{' '}
              {shown.signed.join(', ')}
            </p>
          )}
          <p>{shown.nextStep}</p>
          {shown.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      )}
      {preview.isError && (
        <ErrorText error={preview.error} fallback="Could not check" />
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <div className="flex flex-wrap gap-2">
        {shown ? (
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !input || !evidence || !reason.trim()}
          >
            {save.isPending ? 'Saving…' : 'Save correction'}
          </Button>
        ) : (
          <Button type="submit" variant="primary" disabled={busy || !input}>
            {preview.isPending ? 'Checking…' : 'Show affected documents'}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function FileSelect({
  id,
  files,
  value,
  onChange,
}: {
  id: string;
  files: EvidenceFile[];
  value: string;
  onChange: (documentId: string) => void;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={inputClass}
    >
      <option value="">Choose a document</option>
      {files.map((f) => (
        <option key={f.documentId} value={f.documentId}>
          {f.fileName}
          {f.addedAt ? ` (${formatDate(f.addedAt)})` : ''}
        </option>
      ))}
    </select>
  );
}

function HistoryItem({
  claimId,
  correction: h,
  files,
  canConfirm,
  onDone,
}: {
  claimId: string;
  correction: IdentityCorrection;
  files: EvidenceFile[];
  canConfirm: boolean;
  onDone: () => void;
}) {
  return (
    <li className="space-y-1 py-3 text-sm text-gray-700">
      <p className="text-xs text-gray-500">
        {formatDate(h.at, true)} ·{' '}
        {h.by ? (h.by.name ?? h.by.email) : 'former staff member'} ·{' '}
        {PERSON_LABELS[h.person]}
      </p>
      <ul className="break-words font-medium">
        {h.changes.map((c) => (
          <li key={c.field}>{changeLine(c)}</li>
        ))}
      </ul>
      <p className="whitespace-pre-wrap break-words">{h.reason}</p>
      <p className="break-words text-xs text-gray-500">
        Proof: {h.evidence?.fileName ?? 'file removed'}
        {h.supersededVersion
          ? ` · law firm had pack version ${h.supersededVersion}`
          : ''}
        {h.affected.length ? ` · affects ${h.affected.join(', ')}` : ''}
      </p>
      {h.signed.map((p) => (
        <PaperRow
          key={p.key}
          claimId={claimId}
          correction={h}
          paper={p}
          files={files}
          canConfirm={canConfirm}
          onDone={onDone}
        />
      ))}
    </li>
  );
}

/** One signed paper: still missing, or the new one with its file. */
function PaperRow({
  claimId,
  correction,
  paper,
  files,
  canConfirm,
  onDone,
}: {
  claimId: string;
  correction: IdentityCorrection;
  paper: SignedPaper;
  files: EvidenceFile[];
  canConfirm: boolean;
  onDone: () => void;
}) {
  const [file, setFile] = useState('');
  const [note, setNote] = useState('');
  const [opened, setOpened] = useState(false);
  const id = `paper-${correction.id}-${paper.key}`;
  const save = useMutation({
    mutationFn: () =>
      confirmPaper(claimId, correction.id, {
        key: paper.key,
        evidenceDocumentId: file,
        note: note.trim(),
        opened: true,
      }),
    onSuccess: onDone,
  });
  if (paper.settledAt)
    return (
      <p className="text-xs text-gray-600">
        New {paper.label} on file since {formatDate(paper.settledAt)}
      </p>
    );
  const choices = newPapers(files, correction, paper.key);
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-2 text-amber-900">
      <p>New {paper.label} missing. The case is not released before.</p>
      {canConfirm &&
        (choices.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={id} className="sr-only">
              New {paper.label}
            </label>
            <FileSelect
              id={id}
              files={choices}
              value={file}
              onChange={(v) => {
                setFile(v);
                setOpened(false);
              }}
            />
            <label className="flex w-full items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={opened}
                onChange={(e) => setOpened(e.target.checked)}
              />
              I opened the file. It shows the details as they are now.
            </label>
            <label htmlFor={`${id}-note`} className="w-full">
              Note: how and when the paper came
            </label>
            <input
              id={`${id}-note`}
              maxLength={2000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!file || !opened || !note.trim() || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? 'Saving…' : 'I checked it: confirm'}
            </Button>
          </div>
        ) : (
          <p className="text-xs">
            {paper.key === 'direct_forms'
              ? 'Ask the client to sign the changed forms in the account, under “Sign again” on this page. The direct pack stays blocked until then.'
              : 'Request the paper or add the file to the claim first.'}
          </p>
        ))}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}
