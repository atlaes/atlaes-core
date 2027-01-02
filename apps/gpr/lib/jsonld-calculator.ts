/**
 * Structured data of /refund-calculator (calculator handover and markup
 * addendum, 30 Dec 2026). The free calculator is the page's main entity and
 * the only one with the €0 offer; the paid service is a separate entity the
 * page mentions. No FAQPage, Product, rating or changing figure.
 */
import { resolveTokens } from '@/content/tokens';
import { CALC_SCHEMA, PATH } from '@/content/pages/refund-calculator';
import {
  absoluteUrl,
  breadcrumbNode,
  graph,
  organizationStub,
  ORGANIZATION_ID,
  WEBSITE_ID,
  type JsonLdGraph,
} from '@/lib/jsonld';

export function calculatorGraph(): JsonLdGraph {
  const url = absoluteUrl(PATH);
  return graph([
    organizationStub(),
    {
      '@type': 'WebPage',
      '@id': url + '#webpage',
      url,
      name: CALC_SCHEMA.webPageName,
      description: CALC_SCHEMA.webPageDescription,
      inLanguage: 'en',
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORGANIZATION_ID },
      breadcrumb: { '@id': url + '#breadcrumbs' },
      mainEntity: { '@id': url + '#calculator' },
      mentions: { '@id': url + '#service' },
    },
    breadcrumbNode(url + '#breadcrumbs', [
      { name: 'Home', path: '/' },
      { name: 'Refund Calculator', path: PATH },
    ]),
    {
      '@type': 'WebApplication',
      '@id': url + '#calculator',
      name: CALC_SCHEMA.appName,
      url,
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Web browser',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
      description: CALC_SCHEMA.appDescription,
      provider: { '@id': ORGANIZATION_ID },
    },
    {
      '@type': 'Service',
      '@id': url + '#service',
      name: CALC_SCHEMA.serviceName,
      serviceType: 'German pension contribution refund service',
      url,
      areaServed: 'Worldwide',
      description: resolveTokens(CALC_SCHEMA.serviceDescription),
      provider: { '@id': ORGANIZATION_ID },
    },
  ]);
}
