'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getChangedAfterSigning,
  markSignedDetailsChecked,
  type ChangedClaim,
} from '@/lib/document-signing-api';
import { Button, ErrorText, formatDate, inputClass } from '@/components/ui';

const KEY = ['admin-changed-after-signing'];

/**
 * Open GPR claims whose details staff changed after the client signed and
 * before versions were kept. Only a list to look at: no client is asked.
 * Nothing is shown when it is empty.
 */
export function ChangedAfterSigning() {
  const query = useQuery({ queryKey: KEY, queryFn: getChangedAfterSigning });
  if (query.isError)
    return (
      <ErrorText
        error={query.error}
        fallback="Could not load the claims changed after signing"
      />
    );
  if (!query.data?.length) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white">
      <header className="border-b border-gray-100 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-gray-900">
          Changed after signing
          <span className="ml-2 rounded-full bg-gray-100 px-1.5 text-xs tabular-nums text-gray-600">
            {query.data.length}
          </span>
        </h2>
        <p className="text-xs text-gray-500">
          Staff changed these claims after the client signed, before versions
          were kept. Look at each one and decide whether the client should sign
          again. Nobody is asked by itself.
        </p>
      </header>
      <ul className="divide-y divide-gray-100">
        {query.data.map((c) => (
          <Row key={c.claimId} claim={c} />
        ))}
      </ul>
    </section>
  );
}

function Row({ claim: c }: { claim: ChangedClaim }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => markSignedDetailsChecked(c.claimId, note.trim()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
  const id = `checked-${c.claimId}`;
  return (
    <li className="space-y-2 px-4 py-2 text-sm">
      <Link
        href={`/claims/${c.claimId}#sign-again`}
        className="text-gray-900 hover:underline"
      >
        {c.name || c.claimId.slice(0, 8)}
      </Link>
      <p className="text-xs text-gray-600">
        {c.reason === 'route'
          ? 'Moved to another route after signing'
          : 'Details changed after signing'}
        : {c.documents.join(', ')} · signed {formatDate(c.signedAt)} · changed{' '}
        {formatDate(c.changedAt)}
      </p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim() && !save.isPending) save.mutate();
        }}
      >
        <label htmlFor={id} className="sr-only">
          What you checked
        </label>
        <input
          id={id}
          maxLength={2000}
          placeholder="What you checked"
          className={`${inputClass} max-w-xs`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={!note.trim() || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Checked'}
        </Button>
      </form>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </li>
  );
}
