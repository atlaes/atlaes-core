import type { ReactNode } from 'react';

/** Checkbox row of the claim form. */
export default function TickBox({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="claims-checkbox-label">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="claims-checkbox"
        disabled={disabled}
      />
      <div className="claims-checkbox-custom">
        {checked && (
          <svg className="claims-checkbox-check" viewBox="0 0 12 12">
            <path
              d="M10 3L4.5 8.5L2 6"
              stroke="currentColor"
              strokeWidth="2"
              fill="none"
            />
          </svg>
        )}
      </div>
      <span className="claims-checkbox-text">{children}</span>
    </label>
  );
}
