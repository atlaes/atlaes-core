import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/content/registries/links';

// Test hosts (staging, and production while it runs on
// new.germanypensionrefund.com) are not crawled; see NEXT_PUBLIC_NOINDEX in
// resources/web/index.ts and the X-Robots-Tag header in next.config.js.
export default function robots(): MetadataRoute.Robots {
  if (process.env.NEXT_PUBLIC_NOINDEX === '1') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: { userAgent: '*', allow: '/' },
    sitemap: SITE_URL + '/sitemap.xml',
  };
}
