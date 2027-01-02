/**
 * Structured data of the revised country guides, India first (handover and
 * markup addendum, 30 Dec 2026): one Service, one BreadcrumbList and one
 * WebPage that connects them. No FAQ data, no amounts, no timings and no
 * review counts. A page turns it on with `schema.graph: 'webpage'`.
 */
import { countryCrumbs } from '@/content/registries/countries';
import type { CountryPageData } from '@/content/types';
import {
  absoluteUrl,
  breadcrumbNode,
  graph,
  ORGANIZATION_ID,
  organizationStub,
  WEBSITE_ID,
  type JsonLdGraph,
} from './jsonld';

export function countryWebPageGraph(page: CountryPageData): JsonLdGraph {
  const url = absoluteUrl('/' + page.slug);
  return graph([
    {
      '@type': 'WebPage',
      '@id': url + '#webpage',
      url,
      name: page.title,
      description: page.meta,
      inLanguage: 'en',
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORGANIZATION_ID },
      mainEntity: { '@id': url + '#service' },
      breadcrumb: { '@id': url + '#breadcrumbs' },
    },
    {
      '@type': 'Service',
      '@id': url + '#service',
      name: page.schema.serviceName,
      serviceType: 'German pension contribution refund service',
      url,
      description: page.schema.description,
      audience: { '@type': 'Audience', audienceType: page.schema.audienceType },
      provider: organizationStub(),
    },
    breadcrumbNode(
      url + '#breadcrumbs',
      countryCrumbs(page.slug, page.h1).map((c) => ({
        name: c.label,
        path: c.href,
      }))
    ),
  ]);
}
