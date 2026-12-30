import type { MetadataRoute } from 'next';
import { articles } from '@/content/articles';
import { guides } from '@/content/guides';
import {
  COUNTRY_DIRECTORY,
  GENERATED_COUNTRY_SLUGS,
} from '@/content/registries/countries';
import { SITE_URL } from '@/content/registries/links';

/**
 * Indexable pages with a route of their own. Left out: noindex pages
 * (/phoebe, /refundsib, /creet, /data-request, /withdraw-contract),
 * redirect sources, the claim flow and the blog-CMS posts (/post/[slug]).
 */
const PAGES = [
  '/',
  '/how-it-works',
  '/pricing',
  '/testimonials',
  '/refund-calculator',
  '/faqs',
  '/about-us',
  '/blog',
  '/contact-us',
  '/rentenbeitragserstattung',
  '/legalnoticedisclaimer',
  '/privacy-policy',
  '/terms',
  COUNTRY_DIRECTORY.path,
  '/other-countries',
  '/former-yugoslavia',
];

/**
 * Production sitemap, always with the production host. Test hosts
 * (NEXT_PUBLIC_NOINDEX, see app/robots.ts) serve an empty one.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  if (process.env.NEXT_PUBLIC_NOINDEX === '1') return [];
  return [
    ...PAGES,
    ...GENERATED_COUNTRY_SLUGS.map((slug) => '/' + slug),
    ...Object.values(articles).map((a) => a.path),
    ...Object.values(guides).map((g) => g.path),
  ].map((path) => ({ url: SITE_URL + path }));
}
