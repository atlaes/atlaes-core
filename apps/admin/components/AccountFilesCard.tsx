'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { getDocumentDownloadUrl } from '@/lib/admin-api';
import {
  getAccountFiles,
  publishAccountFile,
  sha256Hex,
  withdrawAccountFile,
  type AccountFile,
  type AccountFiles,
} from '@/lib/account-files-api';
import {
  ACCOUNT_FILE_TYPES,
  EMPTY_PUBLISH_FORM,
  accountFileLines,
  fileNameHint,
  fileProblem,
  publishProblem,
  withNewFile,
  type PublishForm,
} from '@/lib/account-file-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatBytes,
  formatDate,
} from '@/components/ui';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import type { ViewerDoc } from '@/components/DocumentViewer';

const inputClass =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-brand-dark focus:outline-none';
const withTime = (iso: string) => formatDate(iso, true);

/**
 * Claim page, GPR: files staff put into the client's account, and taking
 * one out again. Withdrawn files stay listed here with who, when and why.
 */
export function AccountFilesCard({
  claimId,
  wrap,
  onPreview,
  onChanged,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onPreview: (doc: ViewerDoc) => void;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  // Under the claim's key: refreshed with it after a change on the page.
  const key = ['admin-claim', claimId, 'account-files'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => getAccountFiles(claimId),
  });
  const changed = () => {
    queryClient.invalidateQueries({ queryKey: key });
    onChanged?.();
  };
  if (state.isLoading) return wrap(<Spinner />);
  if (!state.data)
    return wrap(
      <ErrorText error={state.error} fallback="Could not load the files" />
    );
  if (!state.data.applicable) return null;
  const { files, blocked } = state.data;
  const current = files.filter((f) => !f.withdrawn);
  const earlier = files.filter((f) => f.withdrawn);
  const row = (f: AccountFile) => (
    <FileRow
      key={f.documentId}
      claimId={claimId}
      file={f}
      all={files}
      onPreview={onPreview}
      onChanged={changed}
    />
  );

  return wrap(
    <div className="space-y-3 text-sm">
      <p className="text-gray-500">
        Files you upload here appear in the client’s account under “Your
        documents”. The client gets no e-mail. Decisions, payment files and
        packs have their own place on this page.
      </p>
      {current.length ? (
        <ul className="divide-y divide-gray-100">{current.map(row)}</ul>
      ) : (
        <p className="text-gray-400">No file uploaded by staff.</p>
      )}
      <ClosedCaseLock control="accountFiles" note>
        {adding && !blocked ? (
          <PublishFields
            claimId={claimId}
            state={state.data}
            current={current}
            onClose={() => setAdding(false)}
            onDone={() => {
              setAdding(false);
              changed();
            }}
          />
        ) : blocked ? (
          <p className="text-xs text-gray-500">{blocked}</p>
        ) : (
          <Button size="sm" onClick={() => setAdding(true)}>
            Upload to customer account
          </Button>
        )}
      </ClosedCaseLock>
      {earlier.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Removed or replaced ({earlier.length}). The client no longer sees
            these.
          </summary>
          <ul className="divide-y divide-gray-100">{earlier.map(row)}</ul>
        </details>
      )}
    </div>
  );
}

function FileRow({
  claimId,
  file: f,
  all,
  onPreview,
  onChanged,
}: {
  claimId: string;
  file: AccountFile;
  all: AccountFile[];
  onPreview: (doc: ViewerDoc) => void;
  onChanged: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const withdraw = useMutation({
    mutationFn: () => withdrawAccountFile(claimId, f.documentId, reason),
    onSuccess: () => {
      setRemoving(false);
      onChanged();
    },
  });
  const field = `account-file-remove-${f.documentId}`;
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words font-medium text-gray-900">
          {f.title}
          <span className="block text-xs font-normal text-gray-500">
            {f.fileName} · {formatBytes(f.fileSize)}
          </span>
        </p>
        <span className="flex items-center gap-2">
          <StatusDot tone={f.withdrawn ? 'neutral' : 'good'}>
            {f.withdrawn ? 'Not in the account' : 'In the account'}
          </StatusDot>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              onPreview({
                title: f.title,
                subtitle: f.fileName,
                fileType: f.fileType,
                load: () => getDocumentDownloadUrl(claimId, f.documentId),
              })
            }
          >
            <Eye className="h-3.5 w-3.5" />
            Preview
          </Button>
          {!f.withdrawn && !removing && (
            <ClosedCaseLock control="accountFiles">
              <Button size="sm" onClick={() => setRemoving(true)}>
                Remove from customer account
              </Button>
            </ClosedCaseLock>
          )}
        </span>
      </div>
      <ul className="text-xs text-gray-500">
        {accountFileLines(f, all, withTime).map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
      {removing && !f.withdrawn && (
        <form
          className="space-y-2 rounded-md border border-gray-200 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            withdraw.mutate();
          }}
        >
          <Field
            label="Why is it removed?"
            htmlFor={field}
            hint="Internal. The client loses access at once; a copy they already downloaded stays with them."
          >
            <textarea
              id={field}
              rows={2}
              required
              maxLength={1000}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={!reason.trim() || withdraw.isPending}
            >
              Remove from customer account
            </Button>
            <Button size="sm" type="button" onClick={() => setRemoving(false)}>
              Cancel
            </Button>
          </div>
          {withdraw.isError && (
            <ErrorText error={withdraw.error} fallback="Could not remove it" />
          )}
        </form>
      )}
    </li>
  );
}

function PublishFields({
  claimId,
  state,
  current,
  onClose,
  onDone,
}: {
  claimId: string;
  state: AccountFiles;
  current: AccountFile[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [form, setForm] = useState<PublishForm>(EMPTY_PUBLISH_FORM);
  const [chosen, setChosen] = useState<{
    file: File;
    url: string;
    requestKey: string;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const choice = useRef(0);
  // The destination as it was confirmed, not as a later refresh shows it.
  const [to] = useState(state.destination);
  const set = (patch: Partial<PublishForm>) =>
    setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    if (!chosen) return;
    return () => URL.revokeObjectURL(chosen.url);
  }, [chosen]);

  async function choose(file: File | undefined) {
    const mine = ++choice.current;
    setChosen(null);
    setForm((f) => withNewFile(f, null));
    const wrong = file ? fileProblem(file) : null;
    setProblem(wrong);
    if (!file || wrong) return;
    try {
      const sha256 = await sha256Hex(file);
      if (mine !== choice.current) return;
      setChosen({
        file,
        url: URL.createObjectURL(file),
        requestKey: crypto.randomUUID(),
      });
      setForm((f) => withNewFile(f, sha256));
    } catch {
      if (mine === choice.current) setProblem('The file could not be read.');
    }
  }

  const publish = useMutation({
    mutationFn: () =>
      publishAccountFile(claimId, {
        file: chosen!.file,
        title: form.title.trim(),
        requestKey: chosen!.requestKey,
        confirmedEmail: to.email,
        confirmedSha256: form.sha256!,
        confirmedOrdinary: form.ordinary,
        replaces: form.replaces || undefined,
        replaceReason: form.replaceReason.trim(),
      }),
    onSuccess: onDone,
  });
  const missing = publishProblem(form);
  const tick = (
    name: 'previewConfirmed' | 'destinationConfirmed' | 'ordinary',
    text: React.ReactNode
  ) => (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={form[name]}
        disabled={!chosen || publish.isPending}
        onChange={(e) => set({ [name]: e.target.checked })}
      />
      <span>{text}</span>
    </label>
  );

  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen && !missing) publish.mutate();
      }}
    >
      <Field
        label="File"
        htmlFor="account-file"
        hint="PDF, JPG or PNG, up to 10 MB."
      >
        <input
          id="account-file"
          type="file"
          accept={ACCOUNT_FILE_TYPES.join(',')}
          disabled={publish.isPending}
          className="block w-full text-xs"
          onChange={(e) => void choose(e.target.files?.[0])}
        />
      </Field>
      {problem && <p className="text-sm text-red-700">{problem}</p>}
      {chosen &&
        (chosen.file.type === 'application/pdf' ? (
          <iframe
            src={chosen.url}
            title="Preview of the file"
            className="h-96 w-full rounded-md border border-gray-200"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={chosen.url}
            alt="Preview of the file"
            className="max-h-96 rounded-md border border-gray-200"
          />
        ))}
      <Field
        label="Name the client sees"
        htmlFor="account-file-title"
        hint={fileNameHint(chosen?.file.name)}
      >
        <input
          id="account-file-title"
          required
          maxLength={120}
          className={inputClass}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </Field>
      {current.length > 0 && (
        <Field
          label="Replaces (optional)"
          htmlFor="account-file-replaces"
          hint="The replaced file leaves the client’s account and stays here for staff."
        >
          <select
            id="account-file-replaces"
            className={inputClass}
            value={form.replaces}
            onChange={(e) => set({ replaces: e.target.value })}
          >
            <option value="">Nothing: an additional file</option>
            {current.map((f) => (
              <option key={f.documentId} value={f.documentId}>
                {f.title}
              </option>
            ))}
          </select>
        </Field>
      )}
      {form.replaces && (
        <Field
          label="Why is it replaced?"
          htmlFor="account-file-why"
          hint="Internal."
        >
          <input
            id="account-file-why"
            required
            maxLength={1000}
            className={inputClass}
            value={form.replaceReason}
            onChange={(e) => set({ replaceReason: e.target.value })}
          />
        </Field>
      )}
      {tick(
        'previewConfirmed',
        'I looked at the preview: this is the right file.'
      )}
      {tick(
        'destinationConfirmed',
        <>
          It belongs to <strong>{to.name ?? 'this client'}</strong>, claim{' '}
          <strong>{to.claimRef}</strong>, account <strong>{to.email}</strong>.
        </>
      )}
      {tick(
        'ordinary',
        'It is not a decision, a payment file or proof, or a pack.'
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={!chosen || !!missing || publish.isPending}
        >
          {publish.isPending ? 'Uploading…' : 'Upload to customer account'}
        </Button>
        <Button
          size="sm"
          type="button"
          disabled={publish.isPending}
          onClick={onClose}
        >
          Cancel
        </Button>
        {missing && <span className="text-xs text-gray-500">{missing}</span>}
      </div>
      {publish.isError && (
        <ErrorText error={publish.error} fallback="Could not upload the file" />
      )}
    </form>
  );
}
