/**
 * "Don't ask me for a review", from the review e-mail, and the opt-out from
 * all optional e-mails, from any of those. One page, no login.
 */
import { apiClient } from './api';

/** The signed part of the link; it stands after the "#". */
export function optOutToken(hash: string): string | null {
  const token = hash.replace(/^#/, '').trim();
  return /^(o\.)?[0-9a-f-]{36}\.[\w-]{43}$/.test(token) ? token : null;
}

export type OptOutAbout = 'review' | 'optional';
/** What the link is about; the server decides by the same mark. */
export const optOutAbout = (hash: string): OptOutAbout =>
  /^#?o\./.test(hash.trim()) ? 'optional' : 'review';

export const OPT_OUT_COPY: Record<
  OptOutAbout,
  { page: string; lead: string; title: string; text: string; done: string }
> = {
  review: {
    page: 'Review requests',
    lead: 'You can tell us not to ask you for a review. This changes nothing about your refund.',
    title: 'Don’t ask me for a review',
    text: 'Confirm this, and we will send you no more e-mails asking for a review.',
    done: 'We will not ask you for a review again.',
  },
  optional: {
    page: 'Optional e-mails',
    lead: 'You can tell us not to send you optional e-mails. This changes nothing about your refund.',
    title: 'No more optional e-mails',
    text: 'Confirm this, and we will send you no more optional e-mails, review requests or application reminders. We will still e-mail you about your refund.',
    done: 'We will send you no more optional e-mails. We will still e-mail you about your refund.',
  },
};

export async function optOutOfReviews(token: string): Promise<void> {
  await apiClient.post('/review-opt-out', { token });
}

/** 400: the link itself is wrong; everything else may work again later. */
export const isBadLink = (error: unknown): boolean =>
  (error as { response?: { status?: number } })?.response?.status === 400;
