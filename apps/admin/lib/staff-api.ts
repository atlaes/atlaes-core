import apiClient from './api';

/** Staff roles (backend utils/staff-roles.ts, routes/staff-admin.ts). */
export type StaffRole = 'manager' | 'case_manager' | 'caller';

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  manager: 'Manager',
  case_manager: 'Case manager',
  caller: 'Caller',
};

export interface StaffMember {
  id: string;
  email: string;
  name: string | null;
  role: StaffRole;
  /** False: nobody set a role yet, the default applies. */
  assigned: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

export async function getStaff(): Promise<StaffMember[]> {
  const { data } = await apiClient.get('/admin/staff');
  return data.staff;
}

export async function setStaffRole(
  id: string,
  role: StaffRole
): Promise<StaffMember> {
  const { data } = await apiClient.put(`/admin/staff/${id}/role`, { role });
  return data.member;
}
