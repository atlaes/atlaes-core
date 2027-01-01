import apiClient from './api';

/** Staff's answers for the V0901 of a surviving spouse. */
export interface SurvivorAnswers {
  maritalStatus: string | null;
  otherSurvivors: boolean | null;
}
export interface SurvivorPackState extends SurvivorAnswers {
  /** False: this claim's pack is not built as a survivor pack. */
  applicable: boolean;
  frozenReason: string | null;
}

export async function getSurvivorAnswers(
  claimId: string
): Promise<SurvivorPackState> {
  const { data } = await apiClient.get(
    `/admin/survivor-pack/claims/${claimId}`
  );
  return data;
}

export async function saveSurvivorAnswers(
  claimId: string,
  answers: SurvivorAnswers
): Promise<SurvivorPackState> {
  const { data } = await apiClient.put(
    `/admin/survivor-pack/claims/${claimId}`,
    answers
  );
  return data;
}
