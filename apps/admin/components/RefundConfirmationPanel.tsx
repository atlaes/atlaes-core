'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRefundConfirmations,
  renewRefundConfirmation,
} from '@/lib/after-payout-api';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const STATUS = {
  pending: 'being written',
  ready: 'in the client’s account',
  failed: 'not written',
  withdrawn: 'withdrawn',
};

/** The confirmation document of one payout; nothing while it is off. */
export function RefundConfirmationPanel({
  claimId,
  releaseId,
}: {
  claimId: string;
  releaseId: string;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-refund-confirmation', claimId, releaseId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getRefundConfirmations(claimId, releaseId),
  });
  const [reason, setReason] = useState('');
  const renew = useMutation({
    mutationFn: () =>
      renewRefundConfirmation(claimId, releaseId, reason.trim() || null),
    onSuccess: () => setReason(''),
    // Also after a refusal: something else may have changed by then.
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  if (q.isError)
    return (
      <ErrorText error={q.error} fallback="Could not load the confirmation" />
    );
  if (!q.data?.length) return null;
  const current = q.data.find((v) => v.status !== 'withdrawn');
  return (
    <section className="space-y-2 border-t border-gray-200 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        Vividius confirmation for the client
      </h3>
      <ul className="space-y-1 text-xs text-gray-600">
        {q.data.map((v) => (
          <li key={v.id}>
            Version {v.version} · {STATUS[v.status]} · {formatDate(v.at, true)}
            {v.withdrawnReason ? ` · ${v.withdrawnReason}` : ''}
            {v.status === 'failed' && v.error ? ` · ${v.error}` : ''}{' '}
            {v.url && (
              <a
                href={v.url}
                target="_blank"
                rel="noreferrer"
                className="text-brand-dark underline"
              >
                Open
              </a>
            )}
          </li>
        ))}
      </ul>
      {current?.status === 'ready' && (
        <Field
          label="Replace it, because"
          htmlFor={`confirmation-${releaseId}`}
          hint="The client sees the new version instead. If none can be written, the current one stays. No e-mail is sent."
        >
          <input
            id={`confirmation-${releaseId}`}
            className={inputClass}
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      )}
      {current && current.status !== 'pending' && (
        <Button
          size="sm"
          variant="ghost"
          disabled={
            renew.isPending || (current.status === 'ready' && !reason.trim())
          }
          onClick={() => renew.mutate()}
        >
          {current.status === 'ready' ? 'Replace' : 'Try again'}
        </Button>
      )}
      {renew.isError && (
        <ErrorText error={renew.error} fallback="Could not write it" />
      )}
    </section>
  );
}
