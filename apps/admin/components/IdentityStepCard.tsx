'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkIdentityChange,
  getIdentityState,
} from '@/lib/identity-window-api';
import {
  PHASE_LABELS,
  changeList,
  checkBody,
  needsCheck,
} from '@/lib/identity-window-rules';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): where the identity step of an order stands, and what the
 * client reported as changed. Until staff mark it as checked, the client can
 * neither download nor upload the certificate. Renders nothing without such
 * a step and without a reported change.
 */
export function IdentityStepCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim', claimId, 'identity-window'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getIdentityState(claimId),
  });
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const check = useMutation({
    mutationFn: (body: { note: string; notify: boolean }) =>
      checkIdentityChange(claimId, body),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data.identity);
      setNote('');
      onChanged();
    },
  });
  if (query.isError)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load this step" />
    );
  const s = query.data;
  if (!s || (!s.phase && !s.changes)) return null;
  const body = checkBody(note, notify);

  return wrap(
    <div className="space-y-3 text-sm text-gray-700">
      {s.phase && (
        <StatusDot tone={s.phase === 'review' ? 'wait' : 'info'}>
          {PHASE_LABELS[s.phase]}
        </StatusDot>
      )}
      {s.opensOn && (
        <p>
          Earliest filing date {formatDate(s.fileFrom)} · identity step from{' '}
          {formatDate(s.opensOn)} ·{' '}
          {s.invitedAt
            ? `invitation sent ${formatDate(s.invitedAt, true)}`
            : 'no invitation sent'}
        </p>
      )}
      {s.changes && (
        <div>
          <p className="font-medium text-gray-900">
            Reported by the client
            {s.answeredAt ? ` on ${formatDate(s.answeredAt, true)}` : ''}
          </p>
          <ul className="list-disc pl-5">
            {changeList(s.changes).map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          {s.changes.note && (
            <p className="mt-1 whitespace-pre-wrap break-words">
              {s.changes.note}
            </p>
          )}
        </div>
      )}
      {s.checkedAt && (
        <p>
          Checked {formatDate(s.checkedAt, true)}
          {s.checkedBy ? ` by ${s.checkedBy}` : ''}: {s.checkNote}
        </p>
      )}
      {needsCheck(s) && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (body) check.mutate(body);
          }}
        >
          <p>
            Correct the client data and the earliest filing date first if they
            are affected. The client then gets a new certificate with these
            details. If the claim is now eligible later, set the new date under
            Eligibility.
          </p>
          <Field label="What did you check?" htmlFor="identity-check-note">
            <textarea
              id="identity-check-note"
              rows={2}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
            />
            E-mail the client the link to the identity step
          </label>
          {check.isError && (
            <ErrorText error={check.error} fallback="Could not save" />
          )}
          <Button type="submit" size="sm" disabled={!body || check.isPending}>
            {check.isPending ? 'Saving…' : 'Mark as checked'}
          </Button>
        </form>
      )}
      {check.isSuccess && (
        <p role="status">
          Saved.{' '}
          {check.data.notified
            ? 'The client has been e-mailed.'
            : 'No e-mail was sent to the client.'}
        </p>
      )}
    </div>
  );
}
