'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  getPackVersionFile,
  getPackVersions,
  type PackVersion,
} from '@/lib/pack-versions-api';
import {
  firmHoldsOldPack,
  packVersionLines,
  packVersionState,
} from '@/lib/pack-version-rules';
import {
  Button,
  ErrorText,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';

/**
 * Claim page: every submission pack the law firm got, with its Aktenzeichen,
 * contents and downloads, and which one was posted. Nothing without a pack.
 */
export function PackVersionsCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const versions = useQuery({
    // Under the claim's key: refreshed with it after a change on the page.
    queryKey: ['admin-claim', claimId, 'pack-versions'],
    queryFn: () => getPackVersions(claimId),
  });
  if (versions.isLoading) return wrap(<Spinner />);
  if (!versions.data)
    return wrap(
      <ErrorText
        error={versions.error}
        fallback="Could not load the pack history"
      />
    );
  if (!versions.data.length)
    return wrap(
      <p className="text-sm text-gray-500">
        No pack yet. It is built when the law firm downloads it.
      </p>
    );
  return wrap(
    <div className="space-y-2">
      {firmHoldsOldPack(versions.data) && (
        <p role="status" className="text-sm text-amber-700">
          The firm has an earlier pack and has not downloaded a current one.
          Nobody has told it by e-mail.
        </p>
      )}
      <ul className="divide-y divide-gray-100">
        {versions.data.map((v) => (
          <VersionRow key={v.id} claimId={claimId} version={v} />
        ))}
      </ul>
    </div>
  );
}

function VersionRow({
  claimId,
  version: v,
}: {
  claimId: string;
  version: PackVersion;
}) {
  const open = useMutation({
    mutationFn: () => getPackVersionFile(claimId, v.id),
    onSuccess: ({ downloadUrl }) => {
      if (downloadUrl) window.open(downloadUrl, '_blank', 'noopener');
    },
  });
  const state = packVersionState(v);
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-gray-900">
          Version {v.version}
          {v.lawFirmRef ? ` · AZ ${v.lawFirmRef}` : ''}
        </p>
        <span className="flex items-center gap-3">
          <StatusDot tone={state.tone}>{state.text}</StatusDot>
          <Button
            size="sm"
            disabled={open.isPending}
            onClick={() => open.mutate()}
          >
            Open
          </Button>
        </span>
      </div>
      <ul className="text-xs text-gray-500">
        {packVersionLines(v, (iso) => formatDate(iso, true)).map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
      {v.documents && (
        <details className="text-xs text-gray-700">
          <summary className="cursor-pointer">
            {v.documents.length} documents
            {v.totalPages ? `, ${v.totalPages} pages` : ''}
          </summary>
          <ol className="mt-1 list-decimal pl-5">
            {v.documents.map((d, i) => (
              <li key={`${i}-${d.key}`}>{d.label}</li>
            ))}
          </ol>
        </details>
      )}
      {open.isSuccess && !open.data.downloadUrl && (
        <p className="text-xs text-red-700">The file is not available.</p>
      )}
      {open.isError && (
        <ErrorText error={open.error} fallback="Could not open the pack" />
      )}
    </li>
  );
}
