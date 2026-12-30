'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmployerFormFields } from '@/components/employers/EmployerFormFields';
import { SchemeEvidence } from '@/components/employers/SchemeEvidence';
import {
  Button,
  ErrorText,
  PageHeader,
  Spinner,
  formatDate,
} from '@/components/ui';
import {
  EMPLOYERS_KEY,
  getEmployer,
  saveEmployer,
  type EmployerDetail,
} from '@/lib/employers-api';
import {
  formChanged,
  fromForm,
  historyText,
  toForm,
} from '@/lib/employer-rules';

export default function EmployerPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const employer = useQuery({
    queryKey: [...EMPLOYERS_KEY, 'one', id],
    queryFn: () => getEmployer(id),
    // A reload in the background would throw away what is being typed.
    refetchOnWindowFocus: false,
  });
  const reload = () =>
    queryClient.invalidateQueries({ queryKey: EMPLOYERS_KEY });
  const back = { href: '/employers', label: 'Employers' };
  if (employer.isLoading) return <Spinner />;
  if (!employer.data)
    return (
      <div>
        <PageHeader title="Employer" back={back} />
        <ErrorText
          error={employer.error}
          fallback="Could not load the employer"
        />
      </div>
    );
  const e = employer.data;
  return (
    <div>
      <PageHeader
        title={e.name}
        back={back}
        subtitle={
          e.staffEdited
            ? 'Added or changed by staff. An import leaves this entry as it is.'
            : 'From the import. Once you change it, an import leaves it as it is.'
        }
      />
      <EditEmployer key={e.updatedAt} employer={e} onSaved={reload} />
      <SchemeEvidence
        employerId={e.id}
        evidence={e.evidence}
        onSaved={reload}
      />
      <section className="max-w-3xl">
        <h2 className="mb-2 text-base font-semibold text-gray-900">History</h2>
        {e.importedAs && e.importedAs !== e.name && (
          <p className="mb-2 text-sm text-gray-500">
            Imported as “{e.importedAs}”.
          </p>
        )}
        {e.history.length === 0 ? (
          <p className="text-sm text-gray-500">No changes yet.</p>
        ) : (
          <ul className="space-y-1 text-sm text-gray-700">
            {e.history.map((h) => (
              <li key={h.id}>
                <span className="text-gray-500">
                  {formatDate(h.at, true)}
                  {h.by ? `, ${h.by}` : ''}:
                </span>{' '}
                {historyText(h)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function EditEmployer({
  employer,
  onSaved,
}: {
  employer: EmployerDetail;
  onSaved: () => Promise<unknown>;
}) {
  const [form, setForm] = useState(toForm(employer));
  const save = useMutation({
    mutationFn: () =>
      saveEmployer(employer.id, {
        ...fromForm(form),
        updatedAt: employer.updatedAt,
      }),
    onSuccess: onSaved,
  });
  return (
    <section className="mb-8 max-w-3xl">
      <EmployerFormFields form={form} onChange={setForm} withActive />
      <div className="mt-3 flex items-center gap-3">
        <Button
          variant="primary"
          disabled={
            !form.name.trim() || !formChanged(form, employer) || save.isPending
          }
          onClick={() => save.mutate()}
        >
          Save
        </Button>
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not save it" />
        )}
      </div>
    </section>
  );
}
