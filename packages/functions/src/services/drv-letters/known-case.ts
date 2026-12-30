/**
 * A letter that was handed in for one case (by the client in the account,
 * by the firm or by staff on the claim). Handover v1.2 ch. 05: "Retain the
 * supplied case context and check for contradictions"; missing or uncertain
 * evidence and conflicting identity stay in Needs matching. The case it was
 * handed in for counts as one detail, so one more from the letter (VSNR,
 * Aktenzeichen or name) is enough, as long as nothing contradicts it. Pure.
 */

import type {
  LetterExtraction,
  LetterMatchMethod,
  LetterMatchReason,
} from '../../drizzle/schema/law-firm-letters';
import { compact } from '../statement-import/match';
import { matchLetter, type LetterCandidate } from '../law-firm-letters/extract';

export interface KnownCaseCheck {
  ok: boolean;
  method: LetterMatchMethod | null;
  reason: LetterMatchReason;
  /** Other cases the letter fits. */
  candidates: string[];
}

export function checkKnownCase(
  text: string,
  fields: LetterExtraction,
  knownId: string,
  all: LetterCandidate[]
): KnownCaseCheck {
  const no = (
    reason: LetterMatchReason,
    candidates: string[] = []
  ): KnownCaseCheck => ({
    ok: false,
    method: null,
    reason,
    candidates: candidates.filter((id) => id !== knownId),
  });
  const known = all.find((c) => c.claimId === knownId);
  if (!known) return no('known_case_unconfirmed');

  const match = matchLetter(text, fields, all);
  if (match.claimId === knownId)
    return {
      ok: true,
      method: match.method,
      reason: match.reason,
      candidates: [],
    };
  if (match.claimId) return no('conflict', [match.claimId]);
  if (match.reason === 'conflict' || match.reason === 'name_conflict')
    return no(match.reason, match.candidates);
  // It fits other cases, and not this one.
  if (match.candidates.length && !match.candidates.includes(knownId))
    return no('conflict', match.candidates);

  const alone = matchLetter(text, fields, [known]);
  if (alone.reason === 'conflict' || alone.reason === 'name_conflict')
    return no(alone.reason, match.candidates);
  // matchLetter does not weigh numbers when only the name fits.
  const vsnr = [known.vsnr, known.svNummer, known.insured?.svNummer]
    .map((v) => compact(v ?? ''))
    .filter((v) => v.length >= 10);
  const foreign = fields.vsnr.filter(
    (v) => !vsnr.some((k) => v.includes(k) || k.includes(v))
  );
  if (vsnr.length ? foreign.length : foreign.length > 1)
    return no('conflict', match.candidates);
  if (alone.reason === 'none')
    return no('known_case_unconfirmed', match.candidates);
  return {
    ok: true,
    method: 'known_case',
    reason: 'known_case',
    candidates: [],
  };
}
