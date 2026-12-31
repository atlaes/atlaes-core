'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth, useCan } from '@/contexts/AuthContext';
import {
  endTakeover,
  getTakeover,
  takeOverContact,
} from '@/lib/client-emails-api';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

/** Who writes to this client: the team, or one senior person themselves. */
export function ContactTakeover({
  claimId,
  onChanged,
}: {
  claimId: string;
  onChanged: () => void;
}) {
  const allowed = useCan()('customer.takeover');
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const key = ['admin-contact-takeover', claimId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => getTakeover(claimId),
  });
  const [open, setOpen] = useState<'start' | 'end' | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const roleText = role ?? data?.you.role ?? '';

  const save = useMutation({
    mutationFn: () =>
      open === 'end'
        ? endTakeover(claimId, reason.trim())
        : takeOverContact(claimId, {
            role: roleText.trim(),
            reason: reason.trim(),
          }),
    onSuccess: () => {
      setOpen(null);
      setReason('');
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({
        queryKey: ['admin-client-message-context', claimId],
      });
      onChanged();
    },
  });

  if (!data) return null;
  const { active, you } = data;
  const mine = !!active && active.userId === user?.id;
  if (!active && !allowed) return null;
  return (
    <div className="space-y-2 text-sm">
      {active && (
        <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-blue-900">
          {active.name}, {active.role}, has had this client contact personally
          since {formatDate(active.since)}. Only they write to the client.
          Reason: {active.reason}
          {!active.hasPhoto && ' No photo is on file, so e-mails carry none.'}
        </p>
      )}
      {allowed && !open && (
        <div className="flex flex-wrap gap-2">
          {!mine && (
            <Button size="sm" onClick={() => setOpen('start')}>
              Take over this client personally
            </Button>
          )}
          {active && (
            <Button size="sm" onClick={() => setOpen('end')}>
              Give the contact back to the team
            </Button>
          )}
        </div>
      )}
      {open && (
        <form
          className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {open === 'start' && (
            <>
              <p className="text-gray-700">
                E-mails you write on this case go out in your name
                {you.name ? ` (${you.name})` : ''}, with your role. Open drafts
                are signed by you. Automatic e-mails keep the team&apos;s name,
                and replies still go to the shared mailbox.
              </p>
              {!you.name && (
                <p className="text-amber-800">
                  Your account has no name yet. Add it first.
                </p>
              )}
              <Field
                label="Your role, as the client reads it"
                htmlFor="takeover-role"
              >
                <input
                  id="takeover-role"
                  className={inputClass}
                  maxLength={60}
                  value={roleText}
                  onChange={(e) => setRole(e.target.value)}
                />
              </Field>
            </>
          )}
          <Field label="Reason (for the team only)" htmlFor="takeover-reason">
            <input
              id="takeover-reason"
              className={inputClass}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={
                save.isPending ||
                reason.trim().length < 3 ||
                (open === 'start' && (!roleText.trim() || !you.name))
              }
            >
              {save.isPending
                ? 'Saving…'
                : open === 'start'
                  ? 'Take over'
                  : 'Give back'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOpen(null)}
            >
              Cancel
            </Button>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
    </div>
  );
}
