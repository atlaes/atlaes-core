'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  decidePartnerConflict,
  flagPartnerConflict,
} from '@/lib/partner-register-api';
import type { PartnerConflictView } from '@/lib/partners-api';
import { useCan } from '@/contexts/AuthContext';
import { Button, ErrorText, formatDate, inputClass } from '@/components/ui';

/**
 * Claim page, Partner card: report that somebody else may have introduced
 * the client. Everyone who works on cases can; a manager decides. The claim
 * goes on meanwhile.
 */
export function PartnerConflict({
  claimId,
  conflicts,
}: {
  claimId: string;
  conflicts: PartnerConflictView[];
}) {
  const queryClient = useQueryClient();
  const manager = useCan()('partners.manage');
  const [text, setText] = useState('');
  const [writing, setWriting] = useState(false);
  const open = conflicts.find((c) => !c.resolvedAt);
  const save = useMutation({
    mutationFn: async () => {
      if (open && manager) await decidePartnerConflict(claimId, text.trim());
      else await flagPartnerConflict(claimId, text.trim());
    },
    onSuccess: () => {
      setText('');
      setWriting(false);
      queryClient.invalidateQueries({
        queryKey: ['admin-claim-attribution', claimId],
      });
    },
  });
  const deciding = !!open && manager;
  return (
    <div className="space-y-2">
      {open && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          <p className="font-medium">
            In dispute since {formatDate(open.openedAt)}. A manager decides; the
            claim continues.
          </p>
          <ul>
            {open.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {conflicts
        .filter((c) => c.resolvedAt)
        .map((c) => (
          <p key={c.openedAt} className="text-xs text-gray-600">
            Conflict decided {formatDate(c.resolvedAt!)}: {c.reasons.join('; ')}
            {c.resolution ? `. Decision: ${c.resolution}` : ''}
          </p>
        ))}
      {writing ? (
        <div className="space-y-2">
          <input
            aria-label={deciding ? 'Decision' : 'What the conflict is'}
            placeholder={
              deciding ? 'What you decided and why' : 'What the conflict is'
            }
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={text.trim().length < 3 || save.isPending}
              onClick={() => save.mutate()}
            >
              Save
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setWriting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={() => setWriting(true)}>
          {deciding ? 'Decide on the conflict' : 'Report a conflict'}
        </Button>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}
