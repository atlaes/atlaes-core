import type { Metadata } from 'next';
import '@/components/marketing/home/home.css';
import '../_core/core.css';
import { OptOutPage } from './OptOutPage';

/** Opened from the review e-mail and optional e-mails (lib/review-opt-out.ts). */
export const metadata: Metadata = {
  title: 'Your choice',
  robots: { index: false, follow: false },
};

export default function NoReviewRequestsRoute() {
  return <OptOutPage />;
}
