import apiClient from './api';
import type { StaffRole } from './staff-api';
import type { TaskPerson } from './staff-tasks-api';

/** Absence and cover (backend routes/staff-cover-admin.ts). Managers only. */
export interface CoverPerson extends TaskPerson {
  role: StaffRole;
  usualSubstituteId: string | null;
}

export interface Absence {
  id: string;
  userId: string;
  /** Null: the usual substitute. */
  substituteId: string | null;
  /** 'calls': a manager had this person's calls covered. */
  scope: 'all' | 'calls';
  startsOn: string;
  /** Null: until a manager ends it (calls only). */
  endsOn: string | null;
  active: boolean;
}

export interface AbsenceInput {
  startsOn: string;
  endsOn: string;
  substituteId: string | null;
}

const BASE = '/admin/staff-cover';

export async function getCover(): Promise<{
  staff: CoverPerson[];
  absences: Absence[];
}> {
  const { data } = await apiClient.get(BASE);
  return data;
}

export async function setUsualSubstitute(
  userId: string,
  substituteId: string | null
): Promise<void> {
  await apiClient.put(`${BASE}/substitutes/${userId}`, { substituteId });
}

/** `id`: change that absence; without it a new one. */
export async function saveAbsence(
  userId: string,
  input: AbsenceInput,
  id: string | null
): Promise<void> {
  if (id) await apiClient.put(`${BASE}/absences/${id}`, input);
  else await apiClient.post(`${BASE}/absences`, { userId, ...input });
}

export async function endAbsence(id: string): Promise<void> {
  await apiClient.post(`${BASE}/absences/${id}/end`);
}

/** Without a substitute the signed-in manager covers. */
export async function coverCalls(
  userId: string,
  substituteId: string | null
): Promise<void> {
  await apiClient.post(`${BASE}/calls`, { userId, substituteId });
}
