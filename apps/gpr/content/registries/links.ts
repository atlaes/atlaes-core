/**
 * Internal link registry with "ship dark" flags.
 *
 * `live: true` only when the route exists in this repo (a page under
 * `apps/gpr/app/`, a redirect in `next.config.js`, or a funnel route).
 * Pages that other streams build (/how-it-works, /a1310-payment-declaration,
 * /download, /post/…) are `live: false` here and are flipped by the stream
 * that adds the route — a rendered dead link fails review, so `SmartLink`
 * renders plain text until then.
 *
 * Country pages are not listed here; `isLiveHref()` consults the country
 * registry for them.
 */
import { COUNTRIES, countryIsLive } from './countries';

export interface LinkTarget {
  path: string;
  label: string;
  live: boolean;
  /** Why the flag is what it is. */
  note?: string;
}

export const SITE_URL = 'https://www.germanypensionrefund.com';
export const DE_SITE_URL = 'https://de.germanypensionrefund.com';

/** Entry of the intake flow. `/get-your-refund` 301s here (next.config.js). */
export const FUNNEL_ENTRY = '/check/3-step';

export const LINKS: Record<string, LinkTarget> = {
  // --- flow entries -----------------------------------------------------
  '/get-your-refund': {
    path: '/get-your-refund',
    label: 'Claim Refund',
    live: true,
    note: '301 → FUNNEL_ENTRY in next.config.js, query preserved',
  },
  '/refund-calculator': {
    path: '/refund-calculator',
    label: 'Refund Calculator',
    live: true,
    note: 'Stream H1 — app/(marketing)/refund-calculator/page.tsx (embeds the calculator)',
  },
  '/check/3-step': {
    path: '/check/3-step',
    label: 'Check my eligibility',
    live: true,
    note: 'existing funnel route',
  },
  '/calculator': {
    path: '/calculator',
    label: 'Refund Calculator',
    live: true,
    note: 'retired jobs calculator; redirects to /refund-calculator (calculator mode, brief 2026-11-13)',
  },
  '/auth': {
    path: '/auth',
    label: 'Log in',
    live: true,
    note: 'existing funnel route',
  },
  // --- marketing pages (Stream D) ----------------------------------------
  '/': {
    path: '/',
    label: 'Home',
    live: true,
    note: 'marketing homepage: app/(marketing)/page.tsx',
  },
  '/rules-by-country': {
    path: '/rules-by-country',
    label: 'Rules by Country',
    live: true,
    note: 'A–Z directory of the country guides: app/(marketing)/rules-by-country/page.tsx',
  },
  '/how-it-works': {
    path: '/how-it-works',
    label: 'How It Works',
    live: true,
    note: 'app/(marketing)/how-it-works/page.tsx',
  },
  '/pricing': {
    path: '/pricing',
    label: 'Pricing',
    live: true,
    note: 'Stream H1 — app/(marketing)/pricing/page.tsx',
  },
  '/testimonials': {
    path: '/testimonials',
    label: 'Testimonials',
    live: true,
    note: 'Stream H1 — app/(marketing)/testimonials/page.tsx',
  },
  '/faqs': {
    path: '/faqs',
    label: 'FAQ',
    live: true,
    note: 'app/(marketing)/faqs/page.tsx',
  },
  '/about-us': {
    path: '/about-us',
    label: 'About Us',
    live: true,
    note: 'Stream H1 — app/(marketing)/about-us/page.tsx',
  },
  '/blog': {
    path: '/blog',
    label: 'News',
    live: true,
    note: 'app/(marketing)/blog/page.tsx',
  },
  '/contact-us': {
    path: '/contact-us',
    label: 'Contact Us',
    live: true,
    note: 'app/(marketing)/contact-us/page.tsx',
  },
  '/legalnoticedisclaimer': {
    path: '/legalnoticedisclaimer',
    label: 'Legal Notice',
    live: true,
    note: 'Stream H1 — app/(marketing)/legalnoticedisclaimer/page.tsx',
  },
  '/data-request': {
    path: '/data-request',
    label: 'Data Access & Deletion Request (GDPR)',
    live: true,
    note: 'app/(marketing)/data-request/page.tsx',
  },
  '/withdraw-contract': {
    path: '/withdraw-contract',
    label: 'Withdraw from contract here',
    live: true,
    note: 'app/(marketing)/withdraw-contract/page.tsx (noindex); linked from the footer and the terms',
  },
  '/privacy-policy': {
    path: '/privacy-policy',
    label: 'Privacy Policy',
    live: true,
    note: 'Stream H1 — app/(marketing)/privacy-policy/page.tsx',
  },
  '/terms': {
    path: '/terms',
    label: 'Terms & Conditions',
    live: true,
    note: 'app/(marketing)/terms/page.tsx; version in content/terms-version.ts',
  },
  // --- guides, downloads, articles (Stream C) ----------------------------
  '/post/how-to-get-a-german-pension-refund': {
    path: '/post/how-to-get-a-german-pension-refund',
    label: 'Refund Guide',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/post/which-german-pension-office-handles-your-claim': {
    path: '/post/which-german-pension-office-handles-your-claim',
    label: 'Which German pension office handles your claim',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/post/german-social-security-number': {
    path: '/post/german-social-security-number',
    label: 'German social security number',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/post/german-pension-refund-waiting-period': {
    path: '/post/german-pension-refund-waiting-period',
    label: 'Waiting period',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/post/brexit': {
    path: '/post/brexit',
    label: 'Brexit',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/post/german-widow-pension': {
    path: '/post/german-widow-pension',
    label: 'German widow pension',
    live: true,
    note: 'Nov 2026 post handoff — route exists under app/(marketing)',
  },
  '/post/vbl-pension-refund': {
    path: '/post/vbl-pension-refund',
    label: 'VBL pension refund',
    live: true,
    note: 'Nov 2026 post handoff — route exists under app/(marketing)',
  },
  '/post/cash-out-german-company-pension-bav': {
    path: '/post/cash-out-german-company-pension-bav',
    label: 'Company pension (bAV) cash-out',
    live: true,
    note: 'Nov 2026 post handoff — route exists under app/(marketing)',
  },
  '/german-pension-refund-processing-time': {
    path: '/german-pension-refund-processing-time',
    label: 'Processing Times & Data',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/download': {
    path: '/download',
    label: 'Downloads — official DRV forms',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/v0901-pension-refund-form-english': {
    path: '/v0901-pension-refund-form-english',
    label: 'V0901 form guide (English)',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/v0900-formular': {
    path: '/v0900-formular',
    label: 'V0900-Formular erklärt (Deutsch)',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/v0100-form': {
    path: '/v0100-form',
    label: 'V0100 account-clarification guide',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/v0800-child-raising-periods': {
    path: '/v0800-child-raising-periods',
    label: 'V0800 child-raising-periods guide',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/a1310-payment-declaration': {
    path: '/a1310-payment-declaration',
    label: 'A1310 payment-declaration guide',
    live: true,
    note: 'Stream C — route exists under app/(marketing)',
  },
  '/rentenbeitragserstattung': {
    path: '/rentenbeitragserstattung',
    label: 'Rentenbeitragserstattung — German hub',
    live: true,
    note: 'app/(marketing)/rentenbeitragserstattung/page.tsx (Stream H4)',
  },
  '/phoebe': {
    path: '/phoebe',
    label: 'Phoebe',
    live: true,
    note: 'EN_ONLY partner landing: app/(marketing)/phoebe/page.tsx (noindex,follow)',
  },
  '/refundsib': {
    path: '/refundsib',
    label: 'Settle in Berlin',
    live: true,
    note: 'EN_ONLY partner landing: app/(marketing)/refundsib/page.tsx (noindex,follow)',
  },
};

export const EXTERNAL = {
  provenExpert: 'https://www.provenexpert.com/germany-pension-refund/',
  provenExpertEn: 'https://www.provenexpert.com/en-us/germany-pension-refund/',
  linkedin: 'https://www.linkedin.com/company/germany-pension-refund',
  instagram: 'https://www.instagram.com/germanypensionrefund/',
  facebook: 'https://www.facebook.com/germanypensionrefund/',
  youtube: 'https://www.youtube.com/channel/UCgDGTV6NorRnQNRCkQDFWXw',
  x: 'https://x.com/PensionRefund',
  trustpilot: 'https://www.trustpilot.com/review/germanypensionrefund.com',
  googleShare: 'https://share.google/cEkYFGVAozOvSsJ5s',
  googleKg:
    'https://www.google.com/search?kgmid=/g/11fsv_bl2n&q=Germany+Pension+Refund',
  atlaes: 'https://atlaes.de/',
} as const;

/** Strip the site origin so registry look-ups work on absolute copy links. */
export function toSitePath(href: string): string {
  if (href.indexOf(SITE_URL) === 0) return href.slice(SITE_URL.length) || '/';
  return href;
}

export function isExternalHref(href: string): boolean {
  return /^(https?:)?\/\//i.test(href) && href.indexOf(SITE_URL) !== 0;
}

/**
 * Whether an internal href may render as a link. Hash-only and mailto/tel
 * links are always live; unknown internal paths are dark by default.
 */
export function isLiveHref(href: string): boolean {
  if (isExternalHref(href)) return true;
  if (/^(#|mailto:|tel:)/.test(href)) return true;
  const path = toSitePath(href).split('#')[0].split('?')[0];
  const entry = LINKS[path];
  if (entry) return entry.live;
  const slug = path.replace(/^\//, '');
  const country = COUNTRIES.find((c) => c.slug === slug);
  if (country) return countryIsLive(country);
  // Unregistered /post/<slug> paths are blog-CMS posts (post/[slug]),
  // published from the admin; the registry cannot know them.
  if (/^\/post\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)) return true;
  return false;
}

export function linkLabel(path: string): string {
  const entry = LINKS[path];
  return entry ? entry.label : path;
}
