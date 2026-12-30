'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { getReview, verifyUpload } from '@/lib/review-api';
import { getDocumentDownloadUrl } from '@/lib/admin-api';
import { earlyStartText, fileTypeOf, showOrderCard } from '@/lib/order-rules';
import { Button, ErrorText, formatDate } from '@/components/ui';
import type { ViewerDoc } from '@/components/DocumentViewer';

/**
 * Claim page, German pension refund: when the client ordered, what is still
 * to come after the order (the certified A1002) and the uploads the
 * automatic check could not confirm, which staff look at and verify. Both
 * hold the approval and the release on the server. Renders nothing for
 * claims with none of the three.
 */
export function OrderCard({
  claimId,
  claimName,
  wrap,
  onPreview,
  onChanged,
}: {
  claimId: string;
  claimName: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onPreview: (doc: ViewerDoc) => void;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  // The same request as the ATLAES check below.
  const key = ['admin-claim-review', claimId];
  const state = useQuery({ queryKey: key, queryFn: () => getReview(claimId) });
  const verify = useMutation({
    mutationFn: (documentId: string) => verifyUpload(claimId, documentId),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      onChanged?.();
    },
  });
  const s = state.data;
  if (!s || !showOrderCard(s)) return null;

  return wrap(
    <div className="space-y-3 text-sm">
      {s.order && (
        <p className="text-gray-700">
          Ordered {formatDate(s.order.placedAt, true)} · Start before the 14-day
          withdrawal period ends: {earlyStartText(s.order.earlyStart)}
        </p>
      )}
      {s.papersMissing.length > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">
          Still to come from the client:{' '}
          {s.papersMissing.map((p) => p.label).join(', ')}. The check starts
          with the upload.
        </p>
      )}
      {s.uncheckedUploads.map((u) => (
        <div
          key={u.documentId}
          className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-3"
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium text-amber-900">
              {u.label}: please verify
            </p>
            <p className="break-words text-xs text-amber-900">
              {u.reason} ({u.fileName})
            </p>
          </div>
          <Button
            size="sm"
            onClick={() =>
              onPreview({
                title: u.label,
                subtitle: claimName,
                fileType: fileTypeOf(u.fileName),
                load: () => getDocumentDownloadUrl(claimId, u.documentId),
              })
            }
          >
            <Eye className="h-3.5 w-3.5" />
            Open
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={verify.isPending}
            onClick={() => verify.mutate(u.documentId)}
          >
            Mark as verified
          </Button>
        </div>
      ))}
      {s.uncheckedUploads.length > 0 && (
        <p className="text-xs text-gray-500">
          The wrong document or not readable? Ask the client for a correction,
          or replace it.
        </p>
      )}
      {verify.isError && (
        <ErrorText error={verify.error} fallback="Could not save" />
      )}
    </div>
  );
}
