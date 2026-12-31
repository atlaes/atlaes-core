'use client';

/** The link says which e-mails it is about, in its part after the "#". */
import { useEffect, useState } from 'react';
import {
  OPT_OUT_COPY,
  optOutAbout,
  type OptOutAbout,
} from '@/lib/review-opt-out';
import { CoreHero } from '../_core/CoreHero';
import { OptOutCard } from './OptOutCard';

export function OptOutPage() {
  const [about, setAbout] = useState<OptOutAbout>('review');
  useEffect(() => setAbout(optOutAbout(window.location.hash)), []);
  const copy = OPT_OUT_COPY[about];
  return (
    <article className="mk-core">
      <CoreHero
        crumbs={[
          { label: 'Home', href: '/' },
          { label: copy.page, href: '/no-review-requests' },
        ]}
        eyebrow="Your choice"
        title={copy.page}
      >
        <p className="mk-core-lead">{copy.lead}</p>
      </CoreHero>
      <section className="mk-hs mk-tone-surface">
        <div className="mk-container">
          <OptOutCard about={about} />
        </div>
      </section>
    </article>
  );
}
