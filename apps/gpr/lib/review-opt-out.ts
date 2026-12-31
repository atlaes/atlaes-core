/** "Don't ask me for a review", from the review e-mail. No login. */
import { apiClient } from './api';

/** The signed part of the link; it stands after the "#". */
export function optOutToken(hash: string): string | null {
  const token = hash.replace(/^#/, '').trim();
  return /^[0-9a-f-]{36}\.[\w-]{43}$/.test(token) ? token : null;
}

export async function optOutOfReviews(token: string): Promise<void> {
  await apiClient.post('/review-opt-out', { token });
}

/** 400: the link itself is wrong; everything else may work again later. */
export const isBadLink = (error: unknown): boolean =>
  (error as { response?: { status?: number } })?.response?.status === 400;
