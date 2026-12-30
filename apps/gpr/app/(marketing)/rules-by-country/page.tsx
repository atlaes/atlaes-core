import type { Metadata } from 'next';
import { directoryPageGraph } from '@/lib/jsonld';
import { pageAlternates } from '@/lib/hreflang';
import {
  COUNTRY_DIRECTORY,
  countryDirectoryGroups,
  countryHref,
  directoryLabel,
} from '@/content/registries/countries';
import {
  DIRECTORY_CITIZENSHIPS,
  DIRECTORY_CRUMBS,
  DIRECTORY_HERO,
  DIRECTORY_LIST,
  DIRECTORY_META,
  DIRECTORY_NOT_LISTED,
} from '@/content/pages/rules-by-country';
import { CountryHero } from '@/components/marketing/country/CountryHero';
import { JsonLd } from '@/components/marketing/ui/JsonLd';
import { Pill } from '@/components/marketing/ui/Pill';
import { Section } from '@/components/marketing/ui/Section';
import { SmartLink } from '@/components/marketing/ui/SmartLink';
import '@/components/marketing/country/country.css';
import './rules-by-country.css';

const { title, description } = DIRECTORY_META;

export const metadata: Metadata = {
  title,
  description,
  alternates: pageAlternates({ path: COUNTRY_DIRECTORY.path }),
  openGraph: {
    title,
    description,
    url: COUNTRY_DIRECTORY.path,
    type: 'website',
  },
  twitter: { card: 'summary_large_image', title, description },
};

/** A–Z directory of the country guides (handover 30 Dec 2026). */
export default function RulesByCountryRoute() {
  return (
    <article className="mk-country mk-directory">
      <JsonLd
        graph={directoryPageGraph({
          path: COUNTRY_DIRECTORY.path,
          name: DIRECTORY_HERO.h1,
          description,
          breadcrumbs: DIRECTORY_CRUMBS.map((c) => ({
            name: c.label,
            path: c.href,
          })),
        })}
      />

      <CountryHero
        crumbs={DIRECTORY_CRUMBS}
        h1={DIRECTORY_HERO.h1}
        hero={DIRECTORY_HERO.blocks}
        actions={
          <Pill href={DIRECTORY_HERO.cta.href} size="lg">
            {DIRECTORY_HERO.cta.label}
          </Pill>
        }
      />

      <Section
        id={DIRECTORY_LIST.id}
        index={1}
        label={DIRECTORY_LIST.label}
        title={DIRECTORY_LIST.h2}
        tone="surface"
        reveal={false}
      >
        <div className="mk-directory-groups">
          {countryDirectoryGroups().map((g) => (
            <div key={g.label}>
              <h3 className="mk-directory-h">{g.label}</h3>
              <ul className="mk-directory-list">
                {g.countries.map((c) => (
                  <li key={c.slug}>
                    <SmartLink
                      href={countryHref(c)}
                      className="mk-link"
                      darkClassName="mk-dark"
                    >
                      {directoryLabel(c)}
                    </SmartLink>
                    {c.audienceNote ? (
                      <>
                        {' '}
                        <span className="mk-directory-note">
                          {c.audienceNote}
                        </span>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Section>

      <Section
        id={DIRECTORY_NOT_LISTED.id}
        index={2}
        label={DIRECTORY_NOT_LISTED.label}
        title={DIRECTORY_NOT_LISTED.h2}
      >
        <p className="mk-p">{DIRECTORY_NOT_LISTED.text}</p>
        <div className="mk-cta-row">
          <Pill href={DIRECTORY_NOT_LISTED.cta.href} size="lg">
            {DIRECTORY_NOT_LISTED.cta.label}
          </Pill>
          <SmartLink href={DIRECTORY_NOT_LISTED.link.href} className="mk-link">
            {DIRECTORY_NOT_LISTED.link.label}
          </SmartLink>
        </div>
      </Section>

      <Section
        id={DIRECTORY_CITIZENSHIPS.id}
        index={3}
        label={DIRECTORY_CITIZENSHIPS.label}
        title={DIRECTORY_CITIZENSHIPS.h2}
        tone="surface"
      >
        <p className="mk-p">{DIRECTORY_CITIZENSHIPS.text}</p>
        <p className="mk-p">
          <SmartLink
            href={DIRECTORY_CITIZENSHIPS.link.href}
            className="mk-link"
          >
            {DIRECTORY_CITIZENSHIPS.link.label}
          </SmartLink>
        </p>
      </Section>
    </article>
  );
}
