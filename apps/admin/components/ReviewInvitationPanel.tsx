'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getReviewInvitation, setReviewOptOut } from '@/lib/after-payout-api';
import { reviewInvitationText } from '@/lib/review-invitation-text';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

/** The one review invitation of a claim, and "no review requests, please". */
export function ReviewInvitationPanel({ claimId }: { claimId: string }) {
  const queryClient = useQueryClient();
  const key = ['admin-review-invitation', claimId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getReviewInvitation(claimId),
  });
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (optedOut: boolean) =>
      setReviewOptOut(claimId, { optedOut, note: note.trim() }),
    onSuccess: () => {
      setOpen(false);
      setNote('');
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({
        queryKey: ['admin-contact-history', claimId],
      });
    },
  });
  if (q.isLoading) return <Spinner />;
  if (q.isError)
    return (
      <ErrorText error={q.error} fallback="Could not load the invitation" />
    );
  const v = q.data;
  if (!v) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Review invitation
      </h3>
      <p className="text-gray-700">{reviewInvitationText(v, formatDate)}</p>
      {v.optOut && (
        <p className="text-xs text-gray-500">
          No review requests since {formatDate(v.optOut.at, true)}:{' '}
          {v.optOut.note}
        </p>
      )}
      {v.optOut?.byClient ? (
        <p className="text-xs text-gray-500">
          The client did this by link. Only the client can undo it.
        </p>
      ) : !open ? (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {v.optOut
            ? 'Client agrees to review requests again'
            : 'Client wants no review requests'}
        </Button>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(!v.optOut);
          }}
        >
          <Field
            label="When and how the client said so"
            htmlFor="review-opt-out"
            hint={
              v.optOut
                ? 'It counts for all claims of this client. An earlier permission for optional e-mails does not come back.'
                : 'Only at the client’s own request. It counts for all claims of this client.'
            }
          >
            <input
              id="review-opt-out"
              className={inputClass}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={save.isPending || note.trim().length < 5}
            >
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the change" />
      )}
    </div>
  );
}
