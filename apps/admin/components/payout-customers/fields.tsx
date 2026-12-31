'use client';

import type { ReactNode } from 'react';
import { Field, inputClass } from '@/components/ui';

/** Small inputs shared by the payout customer forms. */

export function TextField({
  id,
  label,
  value,
  onChange,
  hint,
  placeholder,
  type = 'text',
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  placeholder?: string;
  type?: 'text' | 'email' | 'date';
  disabled?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} disabled:bg-gray-50 disabled:text-gray-400`}
      />
    </Field>
  );
}

export function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-gray-700">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

export const Missing = ({ items }: { items: string[] }) =>
  items.length ? (
    <p className="text-xs text-gray-500">Still missing: {items.join('; ')}.</p>
  ) : null;

export const Notice = ({ children }: { children: ReactNode }) => (
  <div className="break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
    {children}
  </div>
);
