'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  PENSION_OFFICES_KEY,
  savePensionOffice,
  type PensionOffice,
} from '@/lib/office-calls-api';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

/** Hotline, hours and notes of an office: the same for all its cases. */
export function OfficeDetails({ office }: { office: PensionOffice }) {
  const mayEdit = useCan()('offices.edit');
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{
    hotline: string;
    phoneHours: string;
    notes: string;
    verified: boolean;
  } | null>(null);
  const save = useMutation({
    mutationFn: () => savePensionOffice(office.id, form!),
    onSuccess: () => {
      setForm(null);
      queryClient.invalidateQueries({ queryKey: PENSION_OFFICES_KEY });
      queryClient.invalidateQueries({ queryKey: ['office-calls'] });
    },
  });
  if (!form)
    return (
      <div className="space-y-1 text-sm text-gray-700">
        <p>
          <span className="font-medium text-gray-900">
            {office.hotline ?? 'No hotline entered yet'}
          </span>
          {office.phoneHours && ` · ${office.phoneHours}`}
        </p>
        {office.notes && <p className="whitespace-pre-line">{office.notes}</p>}
        <p className="text-xs text-gray-500">
          {office.verifiedAt
            ? `Checked on ${formatDate(office.verifiedAt)}${
                office.verifiedBy
                  ? ` by ${office.verifiedBy.name ?? office.verifiedBy.email}`
                  : ''
              }`
            : 'Not checked yet'}
        </p>
        {mayEdit && (
          <Button
            size="sm"
            onClick={() =>
              setForm({
                hotline: office.hotline ?? '',
                phoneHours: office.phoneHours ?? '',
                notes: office.notes ?? '',
                verified: false,
              })
            }
          >
            Change
          </Button>
        )}
      </div>
    );
  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label="Hotline">
        <input
          className={inputClass}
          maxLength={60}
          value={form.hotline}
          onChange={(e) => setForm({ ...form, hotline: e.target.value })}
        />
      </Field>
      <Field label="Telephone hours">
        <input
          className={inputClass}
          maxLength={500}
          value={form.phoneHours}
          onChange={(e) => setForm({ ...form, phoneHours: e.target.value })}
        />
      </Field>
      <Field
        label="Internal notes"
        hint="For all cases of this office. No client data; a clerk’s direct line belongs to the case."
      >
        <textarea
          className={inputClass}
          rows={3}
          maxLength={5000}
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          checked={form.verified}
          onChange={(e) => setForm({ ...form, verified: e.target.checked })}
        />
        I checked the number and the hours today
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save office'}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => setForm(null)}
        >
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
