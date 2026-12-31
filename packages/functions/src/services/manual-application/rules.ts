/**
 * When a claim needs another application form than the V0901 (launch task
 * 181). Pure.
 *
 * Turkish citizens who live in Türkiye apply on a form of their own (the
 * pension office publishes a German/Turkish one, E5816). The platform has no
 * filler for it, so such a claim is prepared by hand.
 *
 *   dual citizenship  the claim keeps one citizenship, that of the passport
 *                     the client gave. Only that one counts: another one is
 *                     not known here.
 *   a missing or      never leads to the other form. The pack is refused
 *   unreadable value  anyway while citizenship or residence is unknown.
 *   survivor claim    the applicant's residence, and the citizenship of the
 *                     applicant or of the late spouse, whose insurance it is.
 */

import { countryIso } from '../law-firm-pack';
import { isSurvivorClaim } from '../survivor-claim';

const TURKIYE = 'TR';

export interface FormFacts {
  claimType?: string | null;
  nationality: string | null;
  currentCountry: string | null;
  lateSpouse?: { nationality?: string | null } | null;
}

/** For a claim to the pension office (DRV refund); others have no such form. */
export function needsOtherForm(claim: FormFacts): boolean {
  if (countryIso(claim.currentCountry) !== TURKIYE) return false;
  return (
    countryIso(claim.nationality) === TURKIYE ||
    (isSurvivorClaim(claim) &&
      countryIso(claim.lateSpouse?.nationality ?? null) === TURKIYE)
  );
}

/**
 * by_hand        the finished form was uploaded and takes the place of the
 *                V0901 in the pack
 * ordinary_form  a manager decided that the V0901 is right for this claim
 */
export const MANUAL_OUTCOMES = ['by_hand', 'ordinary_form'] as const;
export type ManualOutcome = (typeof MANUAL_OUTCOMES)[number];

/** Follows "Invalid release: " or "Invalid download: ", and stands alone. */
export const PREPARED_BY_HAND =
  'a Turkish citizen who lives in Türkiye applies on another form than the V0901; ATLAES prepares this application by hand';
