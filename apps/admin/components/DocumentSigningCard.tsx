'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  askToSign,
  confirmSignedScan,
  getSigningState,
  signedFileUrl,
  type AskBody,
  type ScanBody,
  type SigningDocument,
  type SigningState,
} from '@/lib/document-signing-api';
import {
  askBody,
  documentStatus,
  toSign,
  versionLine,
} from '@/lib/document-signing-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): the documents the client signed, in versions, and "sign
 * again" for those that changed since. The server decides what changed and
 * who may do what (backend services/document-signing).
 */
export function DocumentSigningCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: ['admin-claim', claimId, 'document-signing'],
    queryFn: () => getSigningState(claimId),
  });
  const [asking, setAsking] = useState(false);
  const after = {
    onSuccess: () => {
      setAsking(false);
      query.refetch();
      onChanged();
    },
    onError: () => void query.refetch(),
  };
  const ask = useMutation({
    mutationFn: (body: AskBody) => askToSign(claimId, body),
    ...after,
  });
  const scan = useMutation({
    mutationFn: (body: ScanBody) => confirmSignedScan(claimId, body),
    ...after,
  });
  const file = useMutation({
    mutationFn: async (versionId: string) => {
      const url = await signedFileUrl(claimId, versionId);
      if (url) window.open(url, '_blank', 'noopener');
    },
  });
  if (query.isLoading) return wrap(<Spinner />);
  const state = query.data;
  if (!state)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load the signed documents"
      />
    );
  const open = state.documents.some((d) => d.status !== 'signed');

  return wrap(
    <div className="space-y-3">
      <ul className="divide-y divide-gray-100">
        {state.documents.map((d) => (
          <li key={d.paper} className="space-y-2 py-3 text-sm">
            <DocumentRow
              document={d}
              openFile={(id) => file.mutate(id)}
              fileBusy={file.isPending}
            />
            {d.scan && state.allowed.confirmScan && (
              <ScanForm
                document={d}
                files={state.files}
                busy={scan.isPending}
                onSave={(documentId, note) =>
                  scan.mutate({
                    paper: d.paper,
                    documentId,
                    note,
                    opened: true,
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {open && state.blocked && (
        <p className="text-sm text-gray-700">{state.blocked}</p>
      )}
      {state.allowed.ask &&
        (asking ? (
          <AskForm
            state={state}
            busy={ask.isPending}
            onSave={(body) => ask.mutate(body)}
            onCancel={() => {
              ask.reset();
              setAsking(false);
            }}
          />
        ) : (
          <Button size="sm" variant="primary" onClick={() => setAsking(true)}>
            Ask the client to sign again
          </Button>
        ))}
      {ask.data && !ask.data.emailed && !asking && (
        <p role="status" className="text-sm text-amber-900">
          The request is in the client’s account. No e-mail was sent.
        </p>
      )}
      {[ask, scan, file].map(
        (m, i) =>
          m.isError && (
            <ErrorText key={i} error={m.error} fallback="That did not work" />
          )
      )}
    </div>
  );
}

function DocumentRow({
  document: d,
  openFile,
  fileBusy,
}: {
  document: SigningDocument;
  openFile: (versionId: string) => void;
  fileBusy: boolean;
}) {
  const status = documentStatus(d, (iso) => formatDate(iso));
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="font-medium text-gray-900">{d.label}</p>
        <StatusDot tone={status.tone} wrap>
          {status.text}
        </StatusDot>
      </div>
      <ul className="space-y-0.5 text-xs text-gray-600">
        {d.versions.map((v) => (
          <li key={v.id} className="break-words">
            {versionLine(v, (iso) => formatDate(iso, true))}
            {v.hasFile && (
              <button
                type="button"
                className="ml-2 underline disabled:opacity-50"
                disabled={fileBusy}
                onClick={() => openFile(v.id)}
              >
                Open
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function ScanForm({
  document: d,
  files,
  busy,
  onSave,
}: {
  document: SigningDocument;
  files: SigningState['files'];
  busy: boolean;
  onSave: (documentId: string, note: string) => void;
}) {
  const [documentId, setDocument] = useState('');
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState('');
  const ready = !!documentId && checked && !!note.trim() && !busy;
  const id = `signed-scan-${d.paper}`;
  return (
    <details className="rounded-md bg-gray-50 p-3">
      <summary className="cursor-pointer text-gray-700">
        The client signed it on paper
      </summary>
      <form
        className="mt-3 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onSave(documentId, note.trim());
        }}
      >
        <Field label="Scan on file" htmlFor={id}>
          <select
            id={id}
            className={inputClass}
            value={documentId}
            onChange={(e) => {
              setDocument(e.target.value);
              setChecked(false);
            }}
          >
            <option value="">Choose a file</option>
            {files.map((f) => (
              <option key={f.documentId} value={f.documentId}>
                {f.fileName}
                {f.addedAt ? ` (${formatDate(f.addedAt)})` : ''}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          I opened the scan. It shows the details as they are now, and the
          client’s signature.
        </label>
        <Field label="Note: how and when the paper came" htmlFor={`${id}-note`}>
          <input
            id={`${id}-note`}
            maxLength={2000}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <Button type="submit" size="sm" disabled={!ready}>
          {busy ? 'Saving…' : 'Use this scan'}
        </Button>
      </form>
    </details>
  );
}

function AskForm({
  state,
  busy,
  onSave,
  onCancel,
}: {
  state: SigningState;
  busy: boolean;
  onSave: (body: AskBody) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    message: '',
    dueDate: '',
    subject: '',
    body: '',
  });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const body = askBody(form, state.route);
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3 text-sm text-gray-900"
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !busy) onSave(body);
      }}
    >
      <p>
        The client signs only:{' '}
        {toSign(state)
          .map((d) => d.label)
          .join(', ')}
        .{' '}
        {state.route === 'law_firm' &&
          'The client gets this as a correction request by e-mail. The case goes back to the ATLAES check and cannot go to the law firm until then.'}
      </p>
      <Field
        label="What changed, and what should the client do? (the client reads this)"
        htmlFor="sign-again-message"
      >
        <textarea
          id="sign-again-message"
          rows={4}
          maxLength={2000}
          className={inputClass}
          value={form.message}
          onChange={(e) => set({ message: e.target.value })}
        />
      </Field>
      <Field label="Due (optional)" htmlFor="sign-again-due">
        <input
          id="sign-again-due"
          type="date"
          className={inputClass}
          value={form.dueDate}
          onChange={(e) => set({ dueDate: e.target.value })}
        />
      </Field>
      {state.route === 'direct' && (
        <>
          <Field
            label="E-mail subject (leave both empty to send none)"
            htmlFor="sign-again-subject"
          >
            <input
              id="sign-again-subject"
              maxLength={200}
              className={inputClass}
              value={form.subject}
              onChange={(e) => set({ subject: e.target.value })}
            />
          </Field>
          <Field label="E-mail text" htmlFor="sign-again-body">
            <textarea
              id="sign-again-body"
              rows={6}
              maxLength={10000}
              className={inputClass}
              value={form.body}
              onChange={(e) => set({ body: e.target.value })}
            />
          </Field>
        </>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!body || busy}>
          {busy ? 'Sending…' : 'Send to the client'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
