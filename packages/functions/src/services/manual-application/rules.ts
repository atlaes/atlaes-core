/**
 * When a claim needs another application form than the V0901 (launch task
 * 181). Pure.
 *
 * Turkish citizens who live outside Germany, in any country, apply on a form
 * of their own (the pension office publishes a German/Turkish one, E5816: "für
 * türkische Staatsangehörige bei Aufenthalt im Ausland"). The platform has no
 * filler for it, so such a claim is prepared by hand.
 *
 *   dual citizenship  the claim keeps one citizenship, that of the passport
 *                     the client gave. Only that one counts. The eligibility
 *                     check on the website asks for a second one, but the
 *                     answer does not come onto the claim.
 *   a missing or      never leads to the other form. The pack is refused
 *   unreadable value  anyway while citizenship or residence is unknown.
 *   survivor claim    the applicant's residence, and the citizenship of the
 *                     applicant or of the late spouse, whose insurance it is.
 */

import { countryIso } from '../law-firm-pack';
import { isSurvivorClaim } from '../survivor-claim';

const TURKIYE = 'TR';
const GERMANY = 'DE';

export interface FormFacts {
  claimType?: string | null;
  nationality: string | null;
  currentCountry: string | null;
  lateSpouse?: { nationality?: string | null } | null;
}

/**
 * For a claim to the pension office (DRV refund); others have no such form.
 * The one place that says who needs the other form.
 */
export function needsOtherForm(claim: FormFacts): boolean {
  const home = countryIso(claim.currentCountry);
  if (!home || home === GERMANY) return false;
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
 * taken_back     that decision was wrong: the claim waits for the form again
 */
export const MANUAL_OUTCOMES = [
  'by_hand',
  'ordinary_form',
  'taken_back',
] as const;
export type ManualOutcome = (typeof MANUAL_OUTCOMES)[number];

/** Follows "Invalid release: " or "Invalid download: ", and stands alone. */
export const PREPARED_BY_HAND =
  'a Turkish citizen who lives outside Germany applies on another form than the V0901; ATLAES prepares this application by hand';

/** Printed in the cover letters, whose font has no other letters. */
const FORM_NAME = /^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ./()-]{0,29}$/;

/** What is wrong with the short name of a form, or null. */
export function formNameProblem(name: string): string | null {
  if (!name)
    return 'Write the short name of the form, for example E5816. The cover letter names it.';
  if (!FORM_NAME.test(name))
    return 'Name of the form: at most 30 characters, only letters, digits, spaces and . / ( ) -';
  if (/V\s*-?0?901/i.test(name))
    return 'The V0901 is the ordinary form. Choose “The V0901 is the right form for this claim” instead.';
  return null;
}
