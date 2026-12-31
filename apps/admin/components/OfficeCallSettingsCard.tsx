'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OfficeCallRulesSetting,
} from '@/lib/ops-settings-api';
import {
  PENSION_OFFICES_KEY,
  addPensionOffice,
  getPensionOffices,
  savePensionOffice,
  type PensionOffice,
} from '@/lib/office-calls-api';
import { OfficeDetails } from '@/components/calls/OfficeDetails';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  Spinner,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → pension office calls: suggested dates and the directory. */
export function OfficeCallSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const value = settings.data?.find((s) => s.key === 'office_call_rules')
    ?.value as OfficeCallRulesSetting | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Pension office calls
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        The dates are suggestions: whoever logs the call can choose another one.
        Planned calls keep their date.
      </p>
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : value ? (
          <Rules key={JSON.stringify(value)} value={value} />
        ) : (
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        )}
      </div>
      <Offices />
    </section>
  );
}

function Rules({ value }: { value: OfficeCallRulesSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(value);
  const save = useMutation({
    mutationFn: () => saveOpsSetting('office_call_rules', form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const days = (key: keyof OfficeCallRulesSetting, label: string, max = 20) => (
    <Field label={label}>
      <input
        type="number"
        min={1}
        max={max}
        required
        className={`${inputClass} max-w-[8rem]`}
        value={form[key] || ''}
        onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}
      />
    </Field>
  );
  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {days(
        'retryWorkingDays',
        'Nobody reached: try again after (working days)'
      )}
      {days(
        'daysBeforeClientUpdate',
        'Call before a promised client update (working days)'
      )}
      {days(
        'failedCallsBeforeLetter',
        'Suggest a letter after so many failed calls in a row'
      )}
      {days(
        'complaintCallDays',
        'Call the office after a complaint was sent (calendar days)',
        60
      )}
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}

function Offices() {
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
    <div className="mt-5 border-t border-gray-100 pt-3">
      <h3 className="text-sm font-medium text-gray-900">Pension offices</h3>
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
    </div>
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
