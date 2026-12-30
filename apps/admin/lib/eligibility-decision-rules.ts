import type {
  EligibilityKind,
  EligibilityOutcome,
  EligibilityState,
  FilingState,
} from './eligibility-decisions-api';

/** Texts and form rules of the "Eligibility" section on a GPR claim. */

export const KIND_LABELS: Record<EligibilityKind, string> = {
  requested: 'Eligibility review requested',
  eligible: 'Eligible',
  eligible_later: 'Eligible later',
  closed_ineligible: 'Closed – Ineligible',
  closed_office_rejection: 'Closed – Rejected by pension office',
  reopened: 'Opened again',
};

export const OUTCOME_LABELS: Record<EligibilityOutcome, string> = {
  eligible: 'Eligible: continue',
  eligible_later: 'Eligible later: wait for the filing date',
  closed_ineligible: 'Cannot proceed: close as ineligible',
  closed_office_rejection: 'Close: rejected by the pension office',
};

/** The pension office can only have rejected what was posted. */
export function outcomes(state: EligibilityState): EligibilityOutcome[] {
  return [
    'eligible',
    ...(state.filingState === 'posted' ? [] : (['eligible_later'] as const)),
    'closed_ineligible',
    ...(state.allowed.closeOfficeRejection
      ? (['closed_office_rejection'] as const)
      : []),
  ];
}

export const isClosing = (o: EligibilityOutcome) =>
  o === 'closed_ineligible' || o === 'closed_office_rejection';

/** What has already left ATLAES; null when nothing has. */
export function filingWarning(state: FilingState): string | null {
  if (state === 'posted')
    return 'The application was already posted to the pension office. Closing the claim does not take it back.';
  if (state === 'downloaded')
    return 'The law firm has already downloaded the pack. It cannot be recalled: the portal shows “Versand gesperrt”, but nobody writes to the firm. Contact it yourself.';
  if (state === 'released')
    return 'The law firm can see this case. It is taken back, but nobody writes to the firm.';
  return null;
}

export interface DecisionFormValues {
  outcome: EligibilityOutcome;
  reason: string;
  date: string;
  confirmed: boolean;
}

/** null while something is missing; the server checks again. */
export function decisionBody(
  form: DecisionFormValues,
  filingState: FilingState,
  today: string
): Record<string, unknown> | null {
  const reason = form.reason.trim();
  if (!reason) return null;
  if (form.outcome === 'eligible_later')
    return form.date > today
      ? {
          outcome: form.outcome,
          reason,
          earliestFilingDate: form.date,
          filingState,
        }
      : null;
  if (isClosing(form.outcome))
    return form.confirmed
      ? { outcome: form.outcome, reason, confirmed: true, filingState }
      : null;
  return { outcome: form.outcome, reason };
}
