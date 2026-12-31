import type { Metadata } from 'next';
import '@/components/marketing/home/home.css';
import { CoreHero } from '../_core/CoreHero';
import '../_core/core.css';
import { OptOutCard } from './OptOutCard';

/** Opened from the review e-mail only (lib/review-opt-out.ts). */
export const metadata: Metadata = {
  title: 'Review requests',
  robots: { index: false, follow: false },
};

export default function NoReviewRequestsRoute() {
  return (
    <article className="mk-core">
      <CoreHero
        crumbs={[
          { label: 'Home', href: '/' },
          { label: 'Review requests', href: '/no-review-requests' },
        ]}
        eyebrow="Your choice"
        title="Review requests"
      >
        <p className="mk-core-lead">
          You can tell us not to ask you for a review. This changes nothing
          about your refund.
        </p>
      </CoreHero>
      <section className="mk-hs mk-tone-surface">
        <div className="mk-container">
          <OptOutCard />
        </div>
      </section>
    </article>
  );
}
