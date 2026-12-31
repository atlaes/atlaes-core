'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  SERVICE_CHECKS_KEY,
  createServiceCheck,
  getChecksOfClaim,
  type CheckScheme,
} from '@/lib/service-checks-api';
import { SCHEMES, checkState, clientWords } from '@/lib/service-check-rules';
import { SchemeSelect, useCheckRefresh } from '@/components/ServiceCheckWork';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  inputClass,
} from '@/components/ui';

/** Claim page: the client's checks of other pensions, and a new one. */
export function ServiceChecksCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
}) {
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: [...SERVICE_CHECKS_KEY, 'claim', claimId],
    queryFn: () => getChecksOfClaim(claimId),
  });
  if (query.isLoading) return null;
  const d = query.data;
  if (!d)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load the checks" />
    );
  const { note } = clientWords(d.clientSees);
  return wrap(
    <div className="space-y-3 text-sm">
      {d.checks.length ? (
        <ul className="space-y-2">
          {d.checks.map((c) => {
            const state = checkState(c);
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3">
                <Link
                  href={`/additional-services?check=${c.id}`}
                  className="font-medium text-brand-dark hover:underline"
                >
                  {c.employer ?? 'Employer not named'} · {SCHEMES[c.scheme]}
                </Link>
                <StatusDot tone={state.tone} wrap>
                  {state.text}
                </StatusDot>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-gray-600">No check of another German pension.</p>
      )}
      {note && <p className="text-amber-800">{note}</p>}
      {creating ? (
        <Create
          claimId={claimId}
          employers={d.employers}
          clientSees={d.clientSees}
          onClose={() => setCreating(false)}
        />
      ) : (
        <Button size="sm" onClick={() => setCreating(true)}>
          Open a check
        </Button>
      )}
    </div>
  );
}

function Create({
  claimId,
  employers,
  clientSees,
  onClose,
}: {
  claimId: string;
  employers: string[];
  clientSees: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const refresh = useCheckRefresh();
  const [employer, setEmployer] = useState(employers[0] ?? '');
  const [scheme, setScheme] = useState<CheckScheme>('unknown');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => createServiceCheck(claimId, { employer, scheme, note }),
    onSuccess: (id) => {
      void refresh();
      router.push(`/additional-services?check=${id}`);
    },
  });
  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-gray-600">
        One check per pension.
        {clientSees && ' The client sees it in their account.'}
      </p>
      <Field label="Employer" htmlFor="new-check-employer">
        <input
          id="new-check-employer"
          list="new-check-employers"
          className={inputClass}
          maxLength={255}
          value={employer}
          onChange={(e) => setEmployer(e.target.value)}
        />
        <datalist id="new-check-employers">
          {employers.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </Field>
      <Field label="Pension" htmlFor="new-check-scheme">
        <SchemeSelect
          id="new-check-scheme"
          value={scheme}
          onChange={setScheme}
        />
      </Field>
      <Field label="Why (internal)" htmlFor="new-check-note">
        <input
          id="new-check-note"
          required
          className={inputClass}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Open check'}
        </Button>
        <Button type="button" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not open the check" />
      )}
    </form>
  );
}
