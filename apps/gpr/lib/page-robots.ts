import type { Metadata } from 'next';

/**
 * The eligibility check and the sign-in pages are steps, not pages to find
 * in a search: they also carry partner parameters in the address. Search
 * engines leave them out and still follow their links. They must stay
 * crawlable (app/robots.ts), or the rule is never read.
 */
export const STEP_PAGE_ROBOTS: Metadata['robots'] = {
  index: false,
  follow: true,
};
