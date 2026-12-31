import apiClient from './api';

/** "View as customer" (backend routes/customer-view.ts). */
export interface CustomerViewEntry {
  id: string;
  claimId: string;
  client: string | null;
  viewer: string | null;
  startedAt: string;
  /** Null: the client site was never opened with it. */
  openedAt: string | null;
  endedAt: string | null;
  expiresAt: string;
}

export async function startCustomerView(
  claimId: string
): Promise<{ url: string; expiresAt: string }> {
  const { data } = await apiClient.post(
    `/admin/customer-views/claims/${claimId}`
  );
  return data;
}

/** Managers only; newest first. */
export async function getCustomerViews(
  claimId?: string
): Promise<CustomerViewEntry[]> {
  const { data } = await apiClient.get('/admin/customer-views', {
    params: { claimId },
  });
  return data.views;
}
