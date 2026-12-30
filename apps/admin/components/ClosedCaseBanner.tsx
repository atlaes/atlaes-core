'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  ClosedCase,
  endClosedCaseAccess,
  restoreClosedCaseAccess,
} from '@/lib/admin-api';
import { useCan } from '@/contexts/AuthContext';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const REASON: Record<ClosedCase['reason'], string> = {
  completed: 'completed',
  rejected: 'rejected',
  withdrawn: 'withdrawn',
};

/**
 * A closed case is restricted for case managers. Managers see it in full
 * and can give the ordinary access back for this one case. The server
 * decides (backend services/closed-cases.ts); this only shows it.
 */
export function ClosedCaseBanner({
  claimId,
  closedCase,
  onChanged,
}: {
  claimId: string;
  closedCase: ClosedCase | null | undefined;
  onChanged: () => void;
}) {
  const manager = useCan()('closed_cases.manage');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const access = closedCase?.access;
  const mutation = useMutation({
    mutationFn: () =>
      access
        ? endClosedCaseAccess(claimId)
        : restoreClosedCaseAccess(claimId, reason.trim()),
    onSuccess: () => {
      setOpen(false);
      setReason('');
      onChanged();
    },
  });
  if (!closedCase) return null;

  return (
    <div
      className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3"
      data-testid="closed-case"
    >
      <p className="text-sm font-semibold text-gray-900">
        Closed case ({REASON[closedCase.reason]})
      </p>
      {access ? (
        <p className="mt-1 text-sm text-gray-700">
          Case managers have their ordinary access to this case since{' '}
          {formatDate(access.at)}
          {access.by ? `, restored by ${access.by}` : ''}. Reason:{' '}
          {access.reason}
        </p>
      ) : (
        <p className="mt-1 text-sm text-gray-700">
          {manager
            ? 'Case managers can read this case, with bank details masked and passport copies and application documents restricted.'
            : 'Changes are switched off on this page: only a manager can make them. Notes, tasks and contacts with the client still work. Bank details are masked, and passport copies and application documents are restricted. A manager can restore your access to this case.'}
        </p>
      )}
      {manager && (
        <div className="mt-2">
          {access ? (
            <Button
              disabled={mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? 'Saving…' : 'End access'}
            </Button>
          ) : open ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[240px] flex-1">
                <Field
                  label="Why is the access needed? (kept in the timeline)"
                  htmlFor="closed-case-reason"
                  hint="For this case only, until a manager ends it. The case stays closed."
                >
                  <input
                    id="closed-case-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className={inputClass}
                    maxLength={1000}
                    autoFocus
                  />
                </Field>
              </div>
              <Button
                variant="primary"
                disabled={!reason.trim() || mutation.isPending}
                onClick={() => mutation.mutate()}
              >
                {mutation.isPending ? 'Saving…' : 'Restore access'}
              </Button>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button onClick={() => setOpen(true)}>
              Restore access for case managers…
            </Button>
          )}
          {mutation.isError && (
            <ErrorText
              error={mutation.error}
              fallback="Could not change the access"
            />
          )}
        </div>
      )}
    </div>
  );
}
