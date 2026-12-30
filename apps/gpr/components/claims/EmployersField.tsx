'use client';

/**
 * Optional question for all employers in Germany: one EmployerInput per
 * employer. Holds no state of the claim, so it can stand in any step:
 *
 *   const [employers, setEmployers] = useState(employerRows());
 *   <EmployersField value={employers} onChange={setEmployers} />
 *   save: { employerNames: filledRows(employers) }
 */
import { useEffect, useRef } from 'react';
import { Plus, X } from 'lucide-react';
import {
  EMPLOYERS_COPY,
  MAX_EMPLOYERS,
  canAddRow,
  removeRow,
  setRow,
} from '@/lib/employer-list';
import { EmployerInput } from './EmployerInput';
import './employers-field.css';

interface EmployersFieldProps {
  value: string[];
  onChange: (rows: string[]) => void;
  disabled?: boolean;
  /** Whose employers: the wording only. */
  whose?: keyof typeof EMPLOYERS_COPY;
}

export function EmployersField({
  value,
  onChange,
  disabled = false,
  whose = 'own',
}: EmployersFieldProps) {
  const copy = EMPLOYERS_COPY[whose];
  const boxRef = useRef<HTMLDivElement>(null);
  // The row to type in after adding or removing one.
  const focusRow = useRef<number | null>(null);

  useEffect(() => {
    if (focusRow.current === null) return;
    boxRef.current
      ?.querySelectorAll<HTMLInputElement>('input')
      [focusRow.current]?.focus();
    focusRow.current = null;
  }, [value.length]);

  return (
    <div className="claims-form-group" role="group" aria-label={copy.label}>
      <label htmlFor="employer-0" className="claims-label">
        {copy.label} (optional)
      </label>
      <div className="gpr-employers" ref={boxRef}>
        {value.map((name, i) => (
          <div className="gpr-employers-row" key={i}>
            <EmployerInput
              id={`employer-${i}`}
              label={i > 0 ? `Employer ${i + 1}` : undefined}
              value={name}
              onChange={(next) => onChange(setRow(value, i, next))}
              placeholder="Start typing the company name"
              className="claims-input"
              disabled={disabled}
              describedBy="employersHelp"
            />
            {value.length > 1 && (
              <button
                type="button"
                className="gpr-employers-remove"
                aria-label={`Remove ${name.trim() || `employer ${i + 1}`}`}
                disabled={disabled}
                onClick={() => {
                  focusRow.current = Math.max(0, i - 1);
                  onChange(removeRow(value, i));
                }}
              >
                <X className="w-4 h-4" aria-hidden />
              </button>
            )}
          </div>
        ))}
      </div>
      {value.length < MAX_EMPLOYERS && (
        <button
          type="button"
          className="gpr-employers-add"
          disabled={disabled || !canAddRow(value)}
          onClick={() => {
            focusRow.current = value.length;
            onChange([...value, '']);
          }}
        >
          <Plus className="w-4 h-4" aria-hidden />
          Add another employer
        </button>
      )}
      <span className="claims-help-text" id="employersHelp">
        {copy.help}
      </span>
    </div>
  );
}

export default EmployersField;
