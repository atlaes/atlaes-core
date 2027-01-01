/**
 * Structured data of the complete guide (handover of 30 December 2026,
 * `structured-data.mjs` → `guideGraph`): one WebPage, one BlogPosting as
 * its main entity, one BreadcrumbList. Organization and WebSite are
 * referenced by id; the homepage defines them.
 */
import type { ArticleData } from '@/content/articles/types';
import { REVIEWER } from '@/content/site';
import {
  absoluteUrl,
  breadcrumbNode,
  graph,
  ORGANIZATION_ID,
  WEBSITE_ID,
  type JsonLdGraph,
} from './jsonld';

export interface GuideGraphInput {
  page: ArticleData;
  /** Full timestamps from the article record. */
  datePublished: string;
  dateModified: string;
  /** Absolute address. */
  image: string;
}

export function guideGraph({
  page,
  datePublished,
  dateModified,
  image,
}: GuideGraphInput): JsonLdGraph {
  const url = absoluteUrl(page.path);
  const organization = { '@id': ORGANIZATION_ID };
  const shared = {
    url,
    description: page.meta,
    inLanguage: page.lang,
    publisher: organization,
  };
  return graph([
    {
      '@type': 'WebPage',
      '@id': url + '#webpage',
      name: page.headline,
      ...shared,
      isPartOf: { '@id': WEBSITE_ID },
      breadcrumb: { '@id': url + '#breadcrumbs' },
      mainEntity: { '@id': url + '#article' },
    },
    {
      '@type': 'BlogPosting',
      '@id': url + '#article',
      mainEntityOfPage: { '@id': url + '#webpage' },
      headline: page.headline,
      ...shared,
      author: { '@type': 'Person', name: REVIEWER.name },
      datePublished,
      dateModified,
      image,
    },
    breadcrumbNode(
      url + '#breadcrumbs',
      page.crumbs.map((c) => ({ name: c.label, path: c.href || page.path }))
    ),
  ]);
}
