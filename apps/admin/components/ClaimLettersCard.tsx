'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import {
  getClientFiles,
  getClientFileUrl,
  markClientFileReviewed,
  uploadDrvLetter,
  type ClientFile,
} from '@/lib/letters-api';
import type { ViewerDoc } from '@/components/DocumentViewer';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatBytes,
  formatDate,
  inputClass,
} from '@/components/ui';

const KIND_LABELS: Record<ClientFile['kind'], string> = {
  letter: 'Letter from the client',
  requested_document: 'Document the client returned for a request',
  email_letter: 'DRV letter received by e-mail',
};
const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

/**
 * Claim page: letters and documents that came in after the application, and
 * "Upload DRV letter" for one staff received by e-mail. Such a letter goes
 * to the DRV letter queue, not into the client's account.
 */
export function ClaimLettersCard({
  claimId,
  onPreview,
  wrap,
}: {
  claimId: string;
  onPreview: (doc: ViewerDoc) => void;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-client-files', claimId];
  const files = useQuery({
    queryKey: key,
    queryFn: () => getClientFiles(claimId),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ['admin-letters'] });
    queryClient.invalidateQueries({ queryKey: ['admin-letter-count'] });
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
  };
  const review = useMutation({
    mutationFn: (fileId: string) => markClientFileReviewed(claimId, fileId),
    onSuccess: refresh,
  });
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState<{ id: string; duplicate: boolean }>();

  return wrap(
    <div className="space-y-3">
      {uploading && (
        <UploadForm
          claimId={claimId}
          onClose={() => setUploading(false)}
          onSaved={(id, duplicate) => {
            setUploading(false);
            setSaved({ id, duplicate });
            refresh();
          }}
        />
      )}
      {saved && (
        <p role="status" className="text-sm text-emerald-700">
          {saved.duplicate
            ? 'This letter was uploaded before; it was not added again. '
            : 'The letter is in the DRV letter queue. '}
          <Link
            href={`/letters?letter=${saved.id}`}
            className="font-medium underline"
          >
            Open letter
          </Link>
        </p>
      )}
      {files.isLoading ? (
        <Spinner />
      ) : !files.data ? (
        <ErrorText error={files.error} fallback="Could not load the files" />
      ) : files.data.length ? (
        <ul className="divide-y divide-gray-100">
          {files.data.map((f) => (
            <li
              key={f.id}
              className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="break-words text-sm text-gray-900">
                  {f.fileName}
                </p>
                <p className="break-words text-xs text-gray-500">
                  {KIND_LABELS[f.kind]} · {formatDate(f.createdAt, true)}
                  {f.receivedDate
                    ? ` · received ${formatDate(f.receivedDate)}`
                    : ''}{' '}
                  · {formatBytes(f.fileSize)}
                </p>
                {f.note && (
                  <p className="break-words text-xs text-gray-600">{f.note}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <FileState file={f} />
                {!f.letter && !f.correction && !f.reviewedAt && (
                  <Button
                    size="sm"
                    disabled={review.isPending}
                    onClick={() => review.mutate(f.id)}
                  >
                    Mark as checked
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onPreview({
                      title: f.fileName,
                      subtitle: KIND_LABELS[f.kind],
                      fileType: f.fileType,
                      load: () => getClientFileUrl(claimId, f.id),
                    })
                  }
                >
                  Open
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500">
          No letters or returned documents yet.
        </p>
      )}
      {review.isError && (
        <ErrorText error={review.error} fallback="Could not save" />
      )}
    </div>,
    !uploading && (
      <Button
        size="sm"
        onClick={() => {
          setSaved(undefined);
          setUploading(true);
        }}
      >
        <Upload className="h-3.5 w-3.5" />
        Upload DRV letter
      </Button>
    )
  );
}

function FileState({ file: f }: { file: ClientFile }) {
  if (f.letter)
    return (
      <Link
        href={`/letters?letter=${f.letter.id}`}
        className="text-xs text-brand-dark hover:underline"
      >
        {f.letter.open ? 'Open in DRV letters' : 'Handled in DRV letters'}
      </Link>
    );
  if (f.correction)
    return (
      <span className="text-xs text-gray-500">
        For the ATLAES check, see there
      </span>
    );
  return f.reviewedAt ? (
    <span className="text-xs text-gray-500">
      Checked {formatDate(f.reviewedAt)}
      {f.reviewedBy ? ` by ${f.reviewedBy}` : ''}
    </span>
  ) : (
    <StatusDot tone="wait">To check</StatusDot>
  );
}

function UploadForm({
  claimId,
  onClose,
  onSaved,
}: {
  claimId: string;
  onClose: () => void;
  onSaved: (letterId: string, duplicate: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [receivedDate, setReceivedDate] = useState(todayBerlin());
  const [emailFrom, setEmailFrom] = useState('');
  const [note, setNote] = useState('');
  const upload = useMutation({
    mutationFn: () =>
      uploadDrvLetter(claimId, {
        file: file!,
        receivedDate,
        emailFrom: emailFrom.trim(),
        note: note.trim(),
      }),
    onSuccess: (r) => onSaved(r.letter.id, r.duplicate),
  });
  return (
    <div className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
      <p className="text-sm text-gray-600">
        For a letter of the pension office that reached us by e-mail. It goes to
        the DRV letter queue; the client does not see it in the account.
      </p>
      <Field label="Letter (PDF, JPG or PNG, up to 10 MB)" htmlFor="drv-file">
        <input
          id="drv-file"
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block w-full text-sm"
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Received on" htmlFor="drv-received">
          <input
            id="drv-received"
            type="date"
            max={todayBerlin()}
            value={receivedDate}
            onChange={(e) => setReceivedDate(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="E-mail came from" htmlFor="drv-from">
          <input
            id="drv-from"
            value={emailFrom}
            onChange={(e) => setEmailFrom(e.target.value)}
            placeholder="Address or name of the sender"
            className={inputClass}
          />
        </Field>
      </div>
      <Field label="Note (optional)" htmlFor="drv-note">
        <input
          id="drv-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={
            !file || !receivedDate || !emailFrom.trim() || upload.isPending
          }
          onClick={() => upload.mutate()}
        >
          {upload.isPending ? 'Uploading and reading…' : 'Upload letter'}
        </Button>
        <Button variant="ghost" disabled={upload.isPending} onClick={onClose}>
          Cancel
        </Button>
      </div>
      {upload.isError && (
        <ErrorText error={upload.error} fallback="Could not upload" />
      )}
    </div>
  );
}
