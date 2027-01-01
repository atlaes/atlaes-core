/**
 * Marks an ad platform puts on a paid click, and that platform. The one
 * list for every screen that tells an ad click from other traffic.
 */
export const PAID_CLICKS = [
  ['gclid', 'google'],
  ['gbraid', 'google'],
  ['wbraid', 'google'],
  ['msclkid', 'microsoft'],
] as const;
