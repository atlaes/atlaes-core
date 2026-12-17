import type { Metadata } from 'next';
import { pageAlternates } from '@/lib/hreflang';
import {
  absoluteUrl,
  breadcrumbNode,
  graph,
  organizationStub,
  ORGANIZATION_ID,
  WEBSITE_ID,
} from '@/lib/jsonld';
import { Blocks } from '@/components/marketing/ui/Blocks';
import { JsonLd } from '@/components/marketing/ui/JsonLd';
import { JumpMenu } from '@/components/marketing/ui/JumpMenu';
import { Section } from '@/components/marketing/ui/Section';
import {
  PATH,
  TERMS_META,
  TERMS_SECTIONS,
  TERMS_TITLE,
  TERMS_VERSION,
} from '@/content/pages/terms';
import { CoreHero } from '../_core/CoreHero';
import '../_core/core.css';
import './terms.css';

export const metadata: Metadata = {
  title: TERMS_META.title,
  description: TERMS_META.description,
  alternates: pageAlternates({ path: PATH }),
  openGraph: {
    title: TERMS_META.title,
    description: TERMS_META.description,
    url: PATH,
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: TERMS_META.title,
    description: TERMS_META.description,
  },
};

function termsGraph() {
  const url = absoluteUrl(PATH);
  return graph([
    {
      '@type': 'WebPage',
      '@id': url + '#webpage',
      url,
      name: TERMS_META.title,
      description: TERMS_META.description,
      inLanguage: 'en',
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORGANIZATION_ID },
      breadcrumb: { '@id': url + '#breadcrumbs' },
      about: organizationStub(),
    },
    breadcrumbNode(url + '#breadcrumbs', [
      { name: 'Home', path: '/' },
      { name: TERMS_TITLE, path: PATH },
    ]),
  ]);
}

export default function TermsRoute() {
  return (
    <article className="mk-terms mk-core">
      <JsonLd graph={termsGraph()} />

      <CoreHero
        crumbs={[{ label: 'Home', href: '/' }, { label: TERMS_TITLE }]}
        eyebrow="Terms and conditions"
        title={TERMS_TITLE}
      >
        <p className="mk-core-lead">{TERMS_VERSION}</p>
      </CoreHero>

      <Section
        id="terms"
        index={1}
        label="Terms"
        className="mk-terms-section"
        reveal={false}
      >
        <JumpMenu
          items={TERMS_SECTIONS.map((s) => ({
            href: '#' + s.id,
            label: s.n + '. ' + s.h2,
          }))}
        />
        {TERMS_SECTIONS.map((s) => (
          <div key={s.id}>
            <h2 id={s.id} className="mk-h2">
              {s.n}. {s.h2}
            </h2>
            <Blocks blocks={s.blocks} />
          </div>
        ))}
      </Section>
    </article>
  );
}
