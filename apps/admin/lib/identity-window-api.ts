import apiClient from './api';
import type {
  IdentityChanges,
  IdentityPhase,
  UninvitedOrders,
} from './identity-window-rules';

/** Backend routes/identity-window-admin.ts. */
export interface IdentityState {
  phase: IdentityPhase | null;
  /** YYYY-MM-DD */
  fileFrom: string | null;
  /** YYYY-MM-DD; null for an order that never waited. */
  opensOn: string | null;
  invitedAt: string | null;
  /** "Send the invitation again": now, once the step opens, or not at all. */
  sendAgain: 'now' | 'later' | null;
  answeredAt: string | null;
  changes: IdentityChanges | null;
  checkedAt: string | null;
  checkedBy: string | null;
  checkNote: string | null;
}

const url = (claimId: string) => `/admin/identity-window/claims/${claimId}`;

export async function getUninvitedOrders(): Promise<UninvitedOrders> {
  const { data } = await apiClient.get('/admin/identity-window/uninvited');
  return data.orders;
}

export async function getIdentityState(
  claimId: string
): Promise<IdentityState> {
  const { data } = await apiClient.get(url(claimId));
  return data.identity;
}

export async function checkIdentityChange(
  claimId: string,
  body: { note: string; notify: boolean }
): Promise<{ notified: boolean; identity: IdentityState }> {
  const { data } = await apiClient.post(`${url(claimId)}/check`, body);
  return data;
}

export async function sendInvitationAgain(
  claimId: string,
  reason: string
): Promise<IdentityState> {
  const { data } = await apiClient.post(`${url(claimId)}/invite`, { reason });
  return data.identity;
}
