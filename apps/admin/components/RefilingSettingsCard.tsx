'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type RefilingSetting,
} from '@/lib/ops-settings-api';
import { releaseSettingReady } from '@/lib/refiling-rules';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → second application after a rejection: letter and switch. */
export function RefilingSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'refiling');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Second application after a rejection (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Off until the German letter is approved and the law firm confirmed how
        it is sent and signed. While it is off, nothing can be prepared,
        released or recorded, and claims do not show it. If the law firm has a
        file at that moment, its download is closed; to take the file back,
        switch this on again.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : !setting ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <Form
          key={setting.updatedAt}
          value={setting.value as RefilingSetting}
        />
      )}
    </section>
  );
}

function Form({ value }: { value: RefilingSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(value);
  const save = useMutation({
    mutationFn: () => saveOpsSetting('refiling', form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="mt-3 max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="Approved German letter"
        htmlFor="refiling-letter"
        hint="Placeholders: {{client}}, {{dateOfBirth}}, {{insuranceNumber}}, {{pensionOffice}}, {{reference}}, {{firstFiledOn}}, {{decisionDate}}, {{officeReference}}, {{waitingPeriodEnd}}, {{attachments}}, {{date}}"
      >
        <textarea
          id="refiling-letter"
          rows={8}
          maxLength={6000}
          className={inputClass}
          value={form.letterText}
          onChange={(e) => setForm({ ...form, letterText: e.target.value })}
        />
      </Field>
      <label className="flex items-start gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          className="mt-1"
          checked={form.releaseEnabled}
          onChange={(e) =>
            setForm({ ...form, releaseEnabled: e.target.checked })
          }
        />
        <span>
          Second applications can be prepared and released to the law firm
        </span>
      </label>
      <Button
        type="submit"
        variant="primary"
        disabled={save.isPending || !releaseSettingReady(form)}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {!releaseSettingReady(form) && (
        <p className="text-xs text-amber-700">
          Enter the approved letter text first.
        </p>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
