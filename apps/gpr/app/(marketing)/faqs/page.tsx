import type { Metadata } from 'next';
import Link from 'next/link';
import { AttributionCapture } from '@/lib/attribution';
import { pageAlternates } from '@/lib/hreflang';
import { faqCollectionGraph } from '@/lib/jsonld';
import { JsonLd } from '@/components/marketing/ui/JsonLd';
import { Pill } from '@/components/marketing/ui/Pill';
import {
  faqAnswer,
  FAQS_CLOSE,
  FAQS_HERO,
  FAQS_META,
  FAQS_SECTIONS,
  PATH,
  type FaqSection,
} from '@/content/pages/faqs';
import { CoreDeco, CoreHero } from '../_core/CoreHero';
import '../_core/core.css';
import { FaqRuns, FaqSections } from './FaqSections';
import './faqs.css';

export const metadata: Metadata = {
  title: FAQS_META.title,
  description: FAQS_META.description,
  alternates: pageAlternates({ path: PATH }),
  openGraph: {
    title: FAQS_META.title,
    description: FAQS_META.description,
    url: PATH,
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: FAQS_META.title,
    description: FAQS_META.description,
  },
};

/** Without script every answer is shown and the toggles lose their sign. */
const NO_SCRIPT_CSS =
  '.mk-faqs .mk-faqs-answer[hidden]{display:block}.mk-faqs .mk-faqs-toggle::after{display:none}';

/** The whole page and its markup, from one published collection. */
function FaqsPage({ sections }: { sections: FaqSection[] }) {
  return (
    <article className="mk-faqs mk-core">
      <JsonLd
        graph={faqCollectionGraph({
          path: PATH,
          name: FAQS_HERO.h1,
          description: FAQS_META.description,
          breadcrumbs: FAQS_HERO.crumbs.map((c) => ({
            name: c.label,
            path: c.href,
          })),
          entries: sections.flatMap((s) =>
            s.items.map((item) => ({
              id: item.id,
              question: item.question,
              answer: faqAnswer(item),
            }))
          ),
        })}
      />
      <noscript>
        <style dangerouslySetInnerHTML={{ __html: NO_SCRIPT_CSS }} />
      </noscript>
      <AttributionCapture />

      <div data-placement="faq-opening">
        <CoreHero
          crumbs={FAQS_HERO.crumbs}
          eyebrow={FAQS_HERO.eyebrow}
          eyebrowAbove
          title={FAQS_HERO.h1}
          className="mk-faqs-hero"
        >
          <p className="mk-core-lead">{FAQS_HERO.lead}</p>
          <div className="mk-cta-row">
            <Pill href={FAQS_HERO.cta.href}>{FAQS_HERO.cta.label}</Pill>
          </div>
          <p className="mk-p">
            <FaqRuns runs={FAQS_HERO.guide} />
          </p>
          <nav className="mk-faqs-jump" aria-labelledby="faq-jump-label">
            <span id="faq-jump-label">{FAQS_HERO.jumpLabel}</span>
            <ul>
              {sections.map((s) => (
                <li key={s.id}>
                  <a className="mk-link" href={'#' + s.id}>
                    {s.heading}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </CoreHero>
      </div>

      <FaqSections sections={sections} />

      {/* Closing block. Its line is a paragraph, not a heading: the page has
          four H2s, one per question group. */}
      <section
        id={FAQS_CLOSE.id}
        className="mk-core-cta mk-tone-dark"
        data-placement="faq-closing"
      >
        <CoreDeco className="mk-core-deco-cta-l" />
        <CoreDeco className="mk-core-deco-cta-r" />
        <div className="mk-container mk-core-cta-inner" data-reveal="">
          <p className="mk-h2 mk-core-cta-h">{FAQS_CLOSE.text}</p>
          <div className="mk-core-cta-actions">
            <Link
              href={FAQS_CLOSE.cta.href}
              className="mk-pill mk-pill-primary mk-pill-lg"
              data-claim-start="button"
            >
              {FAQS_CLOSE.cta.label}
            </Link>
          </div>
        </div>
      </section>
    </article>
  );
}

export default function FaqsRoute() {
  return <FaqsPage sections={FAQS_SECTIONS} />;
}
