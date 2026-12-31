'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { COUNTRY_OPTIONS } from '@/content/offices';
import type { ClaimStepName } from '@/lib/claims-api';
import {
  QUESTION_COPY,
  type LocalPensionAnswer,
} from '@/lib/eligibility-rules';
import {
  intakeApi,
  stepWarnings,
  unseenWarnings,
  withoutChanged,
  type IntakeWarning,
} from '@/lib/intake-checks';
import { claimsKeys } from '@/lib/queries/claims-queries';

/**
 * The server's warnings for one step. `mayGoOn()` after the step's data is
 * saved: false shows new warnings, and the next "continue" goes on.
 * `changed()` with the fields the client edits hides what was about them.
 */
export function useIntakeChecks(claimId: string, step: ClaimStepName) {
  const query = useQuery({
    queryKey: [...claimsKeys.detail(claimId), 'intake'],
    queryFn: () => intakeApi.get(claimId),
    enabled: !!claimId,
  });
  const [shown, setShown] = useState<IntakeWarning[]>([]);
  const mayGoOn = async (): Promise<boolean> => {
    // Not reachable: the step itself still asks the server.
    const { data, isError } = await query.refetch();
    if (isError) return true;
    if (!unseenWarnings(data, step, shown).length) return true;
    // All of them: one that was seen still applies.
    setShown(stepWarnings(data, step));
    return false;
  };
  const changed = (...fields: string[]) =>
    setShown((prev) => withoutChanged(prev, fields));
  return { view: query.data, shown, mayGoOn, changed };
}

export function IntakeWarnings({ warnings }: { warnings: IntakeWarning[] }) {
  if (!warnings.length) return null;
  return (
    <div className="claims-warning-box" role="alert">
      <div>
        {warnings.map((w) => (
          <div key={w.key}>
            <h4>{w.title}</h4>
            <p>{w.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Same question and answers as the eligibility check. */
export function LocalPensionQuestion({
  country,
  value,
  onChange,
  disabled,
}: {
  country: string;
  value: LocalPensionAnswer | null;
  onChange: (answer: LocalPensionAnswer) => void;
  disabled: boolean;
}) {
  const name = COUNTRY_OPTIONS.find((c) => c.code === country)?.name ?? country;
  return (
    <div className="claims-form-group">
      <label htmlFor="localPension" className="claims-label">
        {QUESTION_COPY.localPension(name)}
      </label>
      <select
        id="localPension"
        value={value ?? ''}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value as LocalPensionAnswer);
        }}
        className="claims-select"
        disabled={disabled}
      >
        <option value="">Please choose</option>
        {QUESTION_COPY.localPensionOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {country === 'XK' && (
        <p className="claims-help-text">{QUESTION_COPY.localPensionHintXK}</p>
      )}
    </div>
  );
}
