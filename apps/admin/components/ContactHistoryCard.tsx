'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getContactHistory,
  setOptionalOptOut,
} from '@/lib/contact-history-api';
import {
  NOT_LISTED,
  entryTitle,
  optionalEmailText,
  optionalKind,
  permissionText,
} from '@/lib/contact-history-rules';
import { TEMPLATE_LABELS } from '@/components/EscrowPayoutCard';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const FIRST = 15;
const DIRECTIONS = {
  out: 'To the client',
  in: 'From the client',
  office: 'Pension office',
};

/**
 * Every contact with the client behind this claim, over all their claims,
 * with their word on optional e-mails and what is planned.
 */
export function ContactHistoryCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-contact-history', claimId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getContactHistory(claimId),
  });
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (optedOut: boolean) =>
      setOptionalOptOut(claimId, { optedOut, note: note.trim() }),
    onSuccess: () => {
      setOpen(false);
      setNote('');
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({
        queryKey: ['admin-review-invitation', claimId],
      });
    },
  });
  if (q.isLoading) return wrap(<Spinner />);
  if (q.isError || !q.data)
    return wrap(
      <ErrorText error={q.error} fallback="Could not load the history" />
    );
  const h = q.data;
  const optedOut =
    h.permission.state === 'opted_out' && h.permission.from === 'optional';
  const shown = all ? h.entries : h.entries.slice(0, FIRST);
  const label = new Map(h.claims.map((c) => [c.claimId, c.label]));
  return wrap(
    <div className="space-y-4 text-sm">
      <div className="space-y-2">
        <p className="text-gray-700">
          <span className="font-medium">Permission for optional e-mails:</span>{' '}
          {permissionText(h.permission, formatDate)}
        </p>
        <p className="text-xs text-gray-500">
          Requests, updates, decisions and payout e-mails always go out.
        </p>
        {optedOut && !h.permission.byStaff ? (
          <p className="text-xs text-gray-500">
            The client opted out by link. Only the client can undo that.
          </p>
        ) : !open ? (
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {optedOut
              ? 'The opt-out was a mistake'
              : 'Client wants no optional e-mails'}
          </Button>
        ) : (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(!optedOut);
            }}
          >
            <Field
              label={
                optedOut
                  ? 'Why the entry was a mistake'
                  : 'When and how the client said so'
              }
              htmlFor="optional-opt-out"
              hint={
                optedOut
                  ? 'The client is then as if never asked. This gives no permission.'
                  : 'It counts for all claims of this client, and also ends review requests and application reminders.'
              }
            >
              <input
                id="optional-opt-out"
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

      {h.optional.length > 0 && (
        <ul className="space-y-1">
          {h.optional.map((o) => (
            <li key={o.id} className="text-gray-700">
              <span className="font-medium">{optionalKind(o.kind)}</span>:{' '}
              {optionalEmailText(o, h.stop, formatDate)}
            </li>
          ))}
        </ul>
      )}

      {h.entries.length === 0 ? (
        <p className="text-gray-500">No contact recorded yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {shown.map((e) => (
            <li key={e.id} className="py-2">
              <p className="text-gray-900">{entryTitle(e, TEMPLATE_LABELS)}</p>
              {e.text && <p className="line-clamp-2 text-gray-600">{e.text}</p>}
              <p className="text-xs text-gray-500">
                {e.at ? formatDate(e.at, true) : formatDate(e.on)} ·{' '}
                {DIRECTIONS[e.direction]}
                {e.claimId && e.claimId !== claimId && (
                  <>
                    {' · '}
                    <Link className="underline" href={`/claims/${e.claimId}`}>
                      Other claim: {label.get(e.claimId) ?? 'open'}
                    </Link>
                  </>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
      {!all && h.entries.length > FIRST && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all {h.entries.length}
        </Button>
      )}
      {all && h.more && (
        <p className="text-xs text-gray-500">
          Only the newest {h.entries.length} are shown.
        </p>
      )}
      <p className="text-xs text-gray-500">{NOT_LISTED}</p>
    </div>
  );
}
