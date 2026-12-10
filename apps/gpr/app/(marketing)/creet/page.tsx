import type { Metadata } from 'next';
import { AttributionCapture } from '@/lib/attribution';
import { pageAlternates } from '@/lib/hreflang';
import { Blocks } from '@/components/marketing/ui/Blocks';
import { Pill } from '@/components/marketing/ui/Pill';
import { RichFaq } from '@/components/marketing/home/RichFaq';
import '@/components/marketing/home/home.css';
import {
  CREET_CHECK,
  CREET_CLOSE,
  CREET_FAQ,
  CREET_FAQ_H2,
  CREET_HERO,
  CREET_META,
  CREET_SECTIONS,
  PATH,
} from '@/content/pages/creet';
import { SIB_HERO } from '@/content/pages/refundsib';
import { CalculatorEmbed } from '../refund-calculator/CalculatorEmbed';
import { CoreCta, CoreHero, CoreRail, CoreSplit } from '../_core/CoreHero';
import { PartnerSections } from '../_core/PartnerSections';
import '../_core/core.css';
import '../refund-calculator/refund-calculator.css';

/**
 * Partner landing for Creet (creet.in, India) — GPR_Creet_Page_NewPlatform
 * _Brief 2026-12-02. noindex, follow; EN only (`/{locale}/creet` → 301,
 * middleware); no structured data. The eligibility flow runs in calculator
 * mode on the page; every record it creates carries `partner = creet`
 * (AttributionCapture partner, lib/attribution.ts).
 */
export const metadata: Metadata = {
  title: CREET_META.title,
  description: CREET_META.description,
  alternates: pageAlternates({ path: PATH }),
  robots: { index: false, follow: true },
  openGraph: {
    title: CREET_META.title,
    description: CREET_META.description,
    url: PATH,
    type: 'website',
  },
};

export default function CreetRoute() {
  const faqIndex = CREET_SECTIONS.length + 2;
  return (
    <article className="mk-creet mk-core">
      <AttributionCapture partner="creet" />

      {/* Hero: same structure as /refundsib and /phoebe */}
      <CoreHero
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Creet users' }]}
        eyebrow="Partner landing page · Creet"
        title={CREET_HERO.h1}
        className="mk-core-partner-hero"
        after={
          <div className="mk-core-notes">
            <div className="mk-core-note-card">
              <p className="mk-label">{CREET_HERO.noticeLabel}</p>
              <Blocks blocks={[CREET_HERO.notice]} />
            </div>
            <div className="mk-core-note-card">
              <p className="mk-label">{SIB_HERO.aboutLabel}</p>
              <Blocks blocks={CREET_HERO.about} />
            </div>
          </div>
        }
      >
        <p className="mk-core-lead">{CREET_HERO.lead}</p>
      </CoreHero>

      {/* The eligibility flow in calculator mode (brief § 2.1–2.2) */}
      <section id="check" className="mk-hs mk-tone-plain mk-calc-widget">
        <div className="mk-container mk-hs-stack">
          <div className="mk-hs-stack mk-core-head">
            <CoreRail index={1} label={CREET_CHECK.label} />
            <h2 className="mk-h2 mk-h2-flush">{CREET_CHECK.h2}</h2>
          </div>
          <div className="mk-calc-embed">
            <CalculatorEmbed />
          </div>
          <p className="mk-p mk-core-w960">{CREET_CHECK.under}</p>
        </div>
      </section>

      <PartnerSections sections={CREET_SECTIONS} firstIndex={2} />

      {/* FAQ — split screen */}
      <CoreSplit id="faq" index={faqIndex} label="FAQ" title={CREET_FAQ_H2}>
        <RichFaq items={CREET_FAQ} />
      </CoreSplit>

      {/* Closing CTA: the flow entry in funnel mode (brief § 2.3) */}
      <CoreCta
        id="ready"
        title={CREET_CLOSE.h2}
        cta={
          <Pill href={CREET_CLOSE.cta.href} size="lg">
            {CREET_CLOSE.cta.label}
          </Pill>
        }
        note={CREET_CLOSE.disclaimer}
      >
        <p className="mk-p">{CREET_CLOSE.text}</p>
      </CoreCta>
    </article>
  );
}
