'use client';

import { Field, inputClass } from '@/components/ui';
import { KIND_LABELS, type EmployerForm } from '@/lib/employer-rules';

/** The fields of an entry, for a new one and for a change. */
export function EmployerFormFields({
  form,
  onChange,
  withActive = false,
}: {
  form: EmployerForm;
  onChange: (form: EmployerForm) => void;
  withActive?: boolean;
}) {
  const set = (over: Partial<EmployerForm>) => onChange({ ...form, ...over });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Name" htmlFor="emp-name" hint="With the legal form">
        <input
          id="emp-name"
          value={form.name}
          maxLength={255}
          onChange={(e) => set({ name: e.target.value })}
          className={inputClass}
        />
      </Field>
      <Field
        label="City"
        htmlFor="emp-city"
        hint="Only where it helps to tell employers apart"
      >
        <input
          id="emp-city"
          value={form.city}
          maxLength={100}
          onChange={(e) => set({ city: e.target.value })}
          className={inputClass}
        />
      </Field>
      <Field
        label="Other names"
        htmlFor="emp-aliases"
        hint="One per line. Clients find the employer by these too."
      >
        <textarea
          id="emp-aliases"
          rows={4}
          value={form.aliases}
          onChange={(e) => set({ aliases: e.target.value })}
          className={inputClass}
        />
      </Field>
      <div className="space-y-3">
        <Field label="Type" htmlFor="emp-kind">
          <select
            id="emp-kind"
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value })}
            className={inputClass}
          >
            <option value="">Not recorded</option>
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {withActive && (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => set({ isActive: e.target.checked })}
            />
            Suggest this employer to clients
          </label>
        )}
      </div>
    </div>
  );
}
