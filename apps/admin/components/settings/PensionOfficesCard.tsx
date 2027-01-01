'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PENSION_OFFICES_KEY,
  addPensionOffice,
  getPensionOffices,
  savePensionOffice,
  type PensionOffice,
} from '@/lib/office-calls-api';
import { OfficeDetails } from '@/components/calls/OfficeDetails';
import { Button, ErrorText, Pill, Spinner, inputClass } from '@/components/ui';

/**
 * Settings → the pension offices: hotline, hours and notes, and which are in
 * use. Callers and case managers find the same list under Pension offices.
 */
export function PensionOfficesCard() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const offices = useQuery({
    queryKey: [...PENSION_OFFICES_KEY, 'all'],
    queryFn: () => getPensionOffices(true),
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: PENSION_OFFICES_KEY });
  const add = useMutation({
    mutationFn: () => addPensionOffice(name.trim()),
    onSuccess: () => {
      setName('');
      refresh();
    },
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Pension offices</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Hotline, telephone hours and notes, the same for all cases of an office.
      </p>
      {offices.isLoading ? (
        <Spinner />
      ) : offices.data ? (
        <ul className="mt-2 divide-y divide-gray-100">
          {offices.data.map((o) => (
            <li key={o.id} className="py-1.5">
              <details>
                <summary className="cursor-pointer text-sm text-gray-800">
                  {o.name}{' '}
                  {!o.active ? (
                    <Pill>Not used</Pill>
                  ) : (
                    !o.verifiedAt && <Pill tone="wait">Not checked</Pill>
                  )}
                </summary>
                <div className="mt-2 space-y-3 pl-4">
                  <OfficeDetails office={o} />
                  <OfficeName office={o} onSaved={refresh} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <ErrorText
          error={offices.error}
          fallback="Could not load the offices"
        />
      )}
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <input
          aria-label="Name of the new office"
          placeholder="Name of the new office"
          className={`${inputClass} max-w-xs`}
          maxLength={255}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button
          size="sm"
          type="submit"
          disabled={!name.trim() || add.isPending}
        >
          Add office
        </Button>
      </form>
      {add.isError && (
        <ErrorText error={add.error} fallback="Could not add the office" />
      )}
    </section>
  );
}

function OfficeName({
  office,
  onSaved,
}: {
  office: PensionOffice;
  onSaved: () => void;
}) {
  const [name, setName] = useState(office.name);
  const save = useMutation({
    mutationFn: (input: { name?: string; active?: boolean }) =>
      savePensionOffice(office.id, input),
    onSuccess: onSaved,
  });
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ name: name.trim() });
      }}
    >
      <input
        aria-label="Name of the office"
        className={`${inputClass} max-w-xs`}
        maxLength={255}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button
        size="sm"
        type="submit"
        disabled={!name.trim() || name.trim() === office.name || save.isPending}
      >
        Rename
      </Button>
      <Button
        size="sm"
        variant="ghost"
        type="button"
        disabled={save.isPending}
        onClick={() => save.mutate({ active: !office.active })}
      >
        {office.active ? 'Do not use any more' : 'Use again'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
