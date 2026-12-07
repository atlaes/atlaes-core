import type { Metadata } from 'next';
import { AttributionCapture } from '@/lib/attribution';
import { pageAlternates } from '@/lib/hreflang';
import { Blocks } from '@/components/marketing/ui/Blocks';
import { Pill } from '@/components/marketing/ui/Pill';
import { RichFaq } from '@/components/marketing/home/RichFaq';
import { FlowCard } from '@/components/marketing/intake/FlowCard';
import '@/components/marketing/home/home.css';
import {
  PATH,
  PHOEBE_CLOSE,
  PHOEBE_FAQ,
  PHOEBE_FAQ_H2,
  PHOEBE_HERO,
  PHOEBE_META,
  PHOEBE_SECTIONS,
  PHOEBE_STEP1,
} from '@/content/pages/phoebe';
import { SIB_HERO, SIB_STEP1 } from '@/content/pages/refundsib';
import { CoreCta, CoreHero, CoreSplit } from '../_core/CoreHero';
import { PartnerSections } from '../_core/PartnerSections';
import '../_core/core.css';

/** Creator landing (YouTube · Phoebe): noindex, follow; EN only; no structured data. */
export const metadata: Metadata = {
  title: PHOEBE_META.title,
  description: PHOEBE_META.description,
  alternates: pageAlternates({ path: PATH }),
  robots: { index: false, follow: true },
  openGraph: {
    title: PHOEBE_META.title,
    description: PHOEBE_META.description,
    url: PATH,
    type: 'website',
  },
};

export default function PhoebeRoute() {
  const faqIndex = PHOEBE_SECTIONS.length + 2;
  const [lead, notice, ...about] = PHOEBE_HERO.intro;
  return (
    <article className="mk-phoebe mk-core">
      <AttributionCapture partner="phoebe" />

      {/* Hero (1080:5118): same structure as /refundsib */}
      <CoreHero
        crumbs={[{ label: 'Home', href: '/' }, { label: "Phoebe's viewers" }]}
        eyebrow="Creator landing page · YouTube · Phoebe"
        title={PHOEBE_HERO.h1}
        className="mk-core-partner-hero"
        after={
          <div className="mk-core-notes">
            <div className="mk-core-note-card">
              <p className="mk-label">{SIB_HERO.noticeLabel}</p>
              <Blocks blocks={[notice]} />
            </div>
            <div className="mk-core-note-card">
              <p className="mk-label">{SIB_HERO.aboutLabel}</p>
              <Blocks blocks={about} />
            </div>
          </div>
        }
      >
        <div className="mk-core-lead-wrap">
          <Blocks blocks={[lead]} />
        </div>
      </CoreHero>

      {/* Step 1: split, navy intake card */}
      <CoreSplit
        id="step-1"
        index={1}
        label={PHOEBE_STEP1.label}
        title={PHOEBE_STEP1.h2}
      >
        <div className="mk-core-intake">
          <p className="mk-core-intake-step">{SIB_STEP1.stepLabel}</p>
          <FlowCard />
        </div>
        <p className="mk-p mk-core-intake-after">{PHOEBE_STEP1.after}</p>
      </CoreSplit>

      <PartnerSections sections={PHOEBE_SECTIONS} firstIndex={2} />

      {/* FAQ — split screen */}
      <CoreSplit id="faq" index={faqIndex} label="FAQ" title={PHOEBE_FAQ_H2}>
        <RichFaq items={PHOEBE_FAQ} />
      </CoreSplit>

      {/* Closing CTA */}
      <CoreCta
        id="ready"
        title={PHOEBE_CLOSE.h2}
        cta={
          <Pill href={PHOEBE_CLOSE.cta.href} size="lg">
            {PHOEBE_CLOSE.cta.label}
          </Pill>
        }
        note={PHOEBE_CLOSE.disclaimer}
      >
        <p className="mk-p">{PHOEBE_CLOSE.text}</p>
      </CoreCta>
    </article>
  );
}
