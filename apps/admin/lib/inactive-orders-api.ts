import apiClient from './api';
import type { DecisionBody, InactiveOrder } from './inactive-order-rules';

/** Orders without an answer (backend routes/inactive-orders-admin.ts). */

export interface InactiveOrders {
  /** Null: no review opens by itself. */
  startsOn: string | null;
  months: number;
  orders: InactiveOrder[];
  /** Ids of claims that could not be read. */
  unreadable: string[];
}

export const INACTIVE_ORDERS_KEY = ['admin-inactive-orders'];

export async function getInactiveOrders(): Promise<InactiveOrders> {
  const { data } = await apiClient.get('/admin/inactive-orders');
  return data;
}

export async function openInactiveReview(
  claimId: string,
  note: string
): Promise<void> {
  await apiClient.post(`/admin/inactive-orders/claims/${claimId}/open`, {
    note,
  });
}

export async function decideInactiveOrder(
  claimId: string,
  body: DecisionBody
): Promise<void> {
  await apiClient.post(
    `/admin/inactive-orders/claims/${claimId}/decision`,
    body
  );
}
