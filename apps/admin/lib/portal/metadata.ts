import type { Metadata } from 'next';

/** The app's own description is English and meant for staff. */
export const PORTAL_DESCRIPTION =
  'Kanzleiportal für Partnerkanzleien: Mandate, Schreiben und Zahlungen.';

export const portalMetadata = (title: string): Metadata => ({
  title: `${title} · Kanzleiportal`,
  description: PORTAL_DESCRIPTION,
});
