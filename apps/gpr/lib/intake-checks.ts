/**
 * What the server found in the application so far (services/intake-checks.ts
 * in the backend): a national ID instead of a passport, an expired passport,
 * a PO box, contributions abroad. The server decides and stops where it has
 * to; this shows a warning once before the client goes on.
 */
import apiClient from './api';
import type { ClaimStepName } from './claims-api';
import type { LocalPensionAnswer } from './eligibility-rules';

export interface IntakeWarning {
  key: string;
  step: ClaimStepName;
  mode: 'warn' | 'refuse';
  title: string;
  text: string;
}

export interface IntakeView {
  /** False on claims started before the checks. */
  applies: boolean;
  warnings: IntakeWarning[];
  localPension: {
    countries: string[];
    country: string | null;
    answer: LocalPensionAnswer | null;
    fromCheck: boolean;
  } | null;
}

/** The state-pension question belongs to this country of residence. */
export const asksLocalPensionFor = (
  view: IntakeView | null | undefined,
  country: string
): boolean => !!view?.localPension?.countries.includes(country);

/** The answer given for this country, in the application or in the check. */
export const knownLocalPension = (
  view: IntakeView | null | undefined,
  country: string
): LocalPensionAnswer | null =>
  view?.localPension?.country === country ? view.localPension.answer : null;

const idOf = (w: IntakeWarning) => `${w.key}|${w.text}`;

/**
 * The warnings of this step the client has not seen yet; with one, the step
 * waits for a second "continue". A refused point is not among them: there
 * the server answers with its reason.
 */
export const unseenWarnings = (
  view: IntakeView | null | undefined,
  step: ClaimStepName,
  seen: readonly IntakeWarning[]
): IntakeWarning[] =>
  (view?.warnings ?? []).filter(
    (w) =>
      w.step === step &&
      w.mode === 'warn' &&
      !seen.some((s) => idOf(s) === idOf(w))
  );

export const PLACE_OF_BIRTH_HINT =
  'If your document does not show it, please type the town or city where you were born.';

export const intakeApi = {
  async get(claimId: string): Promise<IntakeView> {
    const { data } = await apiClient.get(`/claims/${claimId}/intake-checks`);
    return data.intake;
  },
  async saveLocalPension(
    claimId: string,
    country: string,
    answer: LocalPensionAnswer
  ): Promise<void> {
    await apiClient.put(`/claims/${claimId}/intake-checks/local-pension`, {
      country,
      answer,
    });
  },
};
