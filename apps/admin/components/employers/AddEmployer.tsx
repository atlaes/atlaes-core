'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, ErrorText } from '@/components/ui';
import { EMPLOYERS_KEY, addEmployer, listEmployers } from '@/lib/employers-api';
import { fromForm, toForm } from '@/lib/employer-rules';
import { EmployerFormFields } from './EmployerFormFields';

/** New entry. Similar names are shown first; staff decide if it is another. */
export function AddEmployer({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(toForm());
  const name = form.name.trim();
  const params = { q: name, shown: 'all', limit: 5 };
  const similar = useQuery({
    queryKey: [...EMPLOYERS_KEY, 'similar', name],
    queryFn: () => listEmployers(params),
    enabled: name.length >= 3,
    staleTime: 30_000,
  });
  const add = useMutation({
    mutationFn: () => addEmployer(fromForm(form)),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: EMPLOYERS_KEY });
      router.push(`/employers/${created.id}`);
    },
  });
  const hits = name.length >= 3 ? (similar.data?.employers ?? []) : [];
  return (
    <section className="mb-6 max-w-3xl rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="mb-3 text-base font-semibold text-gray-900">
        Add an employer
      </h2>
      <EmployerFormFields form={form} onChange={setForm} />
      {hits.length > 0 && (
        <p className="mt-3 text-sm text-amber-800">
          Already in the directory:{' '}
          {hits.map((e, i) => (
            <span key={e.id}>
              {i > 0 && ', '}
              <Link href={`/employers/${e.id}`} className="underline">
                {e.name}
              </Link>
              {e.isActive ? '' : ' (hidden)'}
            </span>
          ))}
          . Add a new entry only if it is another company.
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button
          variant="primary"
          disabled={!name || add.isPending}
          onClick={() => add.mutate()}
        >
          Add employer
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {add.isError && (
        <div className="mt-2">
          <ErrorText error={add.error} fallback="Could not add it" />
        </div>
      )}
    </section>
  );
}
