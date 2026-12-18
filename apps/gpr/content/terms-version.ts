/**
 * The version of the Terms & Conditions on /terms, in its own module so the
 * claim flow can send it without bundling the whole text.
 *
 * TERMS_VERSION_ID is stored with each claim when the client agrees (claim
 * start and submit; claims.terms_version, migration 0047). Change both
 * constants together whenever the text in content/pages/terms.ts changes.
 */
export const TERMS_VERSION_ID = '2026-12-17';

/** The date line shown on /terms. */
export const TERMS_VERSION = 'Last updated: 17 December 2026';
