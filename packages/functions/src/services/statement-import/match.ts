/**
 * Match a statement credit line to a case (platform brief Part 2, E1):
 * by VSNR and name in the payment reference. Pure — the caller supplies
 * the firm's candidate cases.
 *
 * Rules:
 *  - The firm's own file number (Aktenzeichen, claims.law_firm_ref, e.g.
 *    "06727-26") of exactly one case in the reference → matched ("az+name"
 *    or "az"), unless a VSNR in the reference points at a different case
 *    (then "ambiguous"). DRV puts the firm's AZ on its refund payments and
 *    test cases often carry a dummy VSNR, so this is the surest key.
 *  - An Aktenzeichen of five digits or fewer, or one that reads as a date,
 *    turns up in payment references by chance: it counts only together
 *    with the client's full name or VSNR, alone it is a suggestion.
 *  - VSNR found in the reference (spaces ignored) for exactly one case →
 *    matched ("vsnr+name" when the case's last name is also there, else
 *    "vsnr").
 *  - No VSNR, but first AND last name of exactly one case in the
 *    reference → not matched automatically; goes to the reconciliation
 *    queue with that case as a suggestion (names are not unique enough to
 *    move money on).
 *  - Several cases fit → unmatched ("ambiguous"), all listed as suggestions.
 *  - Nothing found → unmatched ("no VSNR or name in reference").
 */

export interface MatchCandidate {
  claimId: string;
  firstName: string | null;
  lastName: string | null;
  vsnr: string | null;
  /** The firm's Aktenzeichen for the case ("Unser Zeichen"). */
  lawFirmRef?: string | null;
}

export type MatchReason =
  | 'az+name'
  | 'az'
  | 'vsnr+name'
  | 'vsnr'
  | 'az_only'
  | 'name_only'
  | 'ambiguous'
  // GPR only (./gpr-match.ts)
  | 'name+amount'
  | 'az_unknown'
  | 'ref_unclear'
  | 'conflict'
  | 'case_not_open'
  | 'vsnr_only'
  | 'vsnr_unknown'
  | 'name_no_decision'
  | 'name_other_amount'
  | 'none';

export interface MatchResult {
  claimId: string | null;
  reason: MatchReason;
  /** Candidate cases for the reconciliation queue. */
  suggestions: string[];
}

export function normalizeText(s: string): string {
  return ` ${s
    .replace(/[äÄ]/g, 'ae')
    .replace(/[öÖ]/g, 'oe')
    .replace(/[üÜ]/g, 'ue')
    .replace(/[ßẞ]/g, 'ss')
    // Letters without a decomposed form.
    .replace(/[łŁ]/g, 'l')
    .replace(/[øØœŒ]/g, 'oe')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[đĐð]/g, 'd')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()} `;
}

export function compact(s: string): string {
  return normalizeText(s).replace(/\s+/g, '');
}

/** Every name part (e.g. "Van der Berg" → VAN, DER, BERG) appears as a word. */
export function containsName(normRef: string, name: string | null): boolean {
  if (!name) return false;
  const parts = normalizeText(name)
    .trim()
    .split(' ')
    .filter((p) => p.length >= 2);
  if (!parts.length) return false;
  return parts.every((p) => normRef.includes(` ${p} `));
}

/**
 * The firm's file number appears as its own token sequence: "06727-26"
 * matches "…-06727-26" and "06727/26", not "106727-26" or "06727-261".
 * The firm chooses its own format, and a match books money or files a
 * letter: a number short enough to be a date or a month ("12/2026",
 * "KC-14") is no evidence and goes to ATLAES.
 */
export function containsRef(normRef: string, ref: string | null | undefined) {
  if (!ref) return false;
  const norm = normalizeText(ref);
  const digits = norm.replace(/\D/g, '').length;
  if (digits < 7 && !/\d{5}/.test(norm)) return false;
  return normRef.includes(norm);
}

/**
 * An Aktenzeichen that turns up in payment references by chance: at most
 * five digits ("10704", "D-10704", "10704 Berlin") or a date ("20.12.2026",
 * "20261220", "12/2026"), whatever punctuation or words come with it. Reads
 * the same normalised form the matcher compares.
 */
export function isWeakRef(ref: string | null | undefined): boolean {
  const numbers = normalizeText(ref ?? '').match(/\d+/g);
  if (!numbers) return false;
  if (numbers.join('').length <= 5) return true;
  const day = '(0?[1-9]|[12]\\d|3[01])';
  const month = '(0?[1-9]|1[0-2])';
  const year = '(199\\d|20\\d{2})';
  const dates = [
    `${day} ${month} ${year}`,
    `${year} ${month} ${day}`,
    `${month} ${year}`,
    // Written without separators, one number.
    `(0[1-9]|[12]\\d|3[01])(0[1-9]|1[0-2])${year}`,
    `${year}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])`,
  ];
  return new RegExp(`^(${dates.join('|')})$`).test(numbers.join(' '));
}

export function matchStatementLine(
  reference: string,
  candidates: MatchCandidate[],
  payer = ''
): MatchResult {
  const ref = `${reference} ${payer}`;
  const normRef = normalizeText(ref);
  const compactRef = compact(ref);

  const byVsnr = candidates.filter((c) => {
    const v = c.vsnr ? compact(c.vsnr) : '';
    return v.length >= 10 && compactRef.includes(v);
  });

  const weakAz = candidates.filter(
    (c) =>
      isWeakRef(c.lawFirmRef) && normRef.includes(normalizeText(c.lawFirmRef!))
  );
  const byAz = candidates.filter((c) =>
    isWeakRef(c.lawFirmRef)
      ? weakAz.includes(c) &&
        (byVsnr.includes(c) ||
          (containsName(normRef, c.lastName) &&
            containsName(normRef, c.firstName)))
      : containsRef(normRef, c.lawFirmRef)
  );
  if (byAz.length === 1) {
    const c = byAz[0];
    if (byVsnr.length && !byVsnr.some((v) => v.claimId === c.claimId)) {
      return {
        claimId: null,
        reason: 'ambiguous',
        suggestions: [c, ...byVsnr].map((x) => x.claimId),
      };
    }
    return {
      claimId: c.claimId,
      reason: containsName(normRef, c.lastName) ? 'az+name' : 'az',
      suggestions: [],
    };
  }
  if (byVsnr.length === 1) {
    const c = byVsnr[0];
    return {
      claimId: c.claimId,
      reason: containsName(normRef, c.lastName) ? 'vsnr+name' : 'vsnr',
      suggestions: [],
    };
  }
  if (byVsnr.length > 1) {
    // Same VSNR on several cases (e.g. an earlier closed case): the name
    // decides when it singles one out.
    const named = byVsnr.filter((c) => containsName(normRef, c.lastName));
    if (named.length === 1) {
      return {
        claimId: named[0].claimId,
        reason: 'vsnr+name',
        suggestions: [],
      };
    }
    return {
      claimId: null,
      reason: 'ambiguous',
      suggestions: byVsnr.map((c) => c.claimId),
    };
  }

  const byName = candidates.filter(
    (c) =>
      containsName(normRef, c.lastName) && containsName(normRef, c.firstName)
  );
  if (byName.length === 1) {
    return {
      claimId: null,
      reason: 'name_only',
      suggestions: [byName[0].claimId],
    };
  }
  if (byName.length > 1) {
    return {
      claimId: null,
      reason: 'ambiguous',
      suggestions: byName.map((c) => c.claimId),
    };
  }
  if (weakAz.length)
    return {
      claimId: null,
      reason: weakAz.length === 1 ? 'az_only' : 'ambiguous',
      suggestions: weakAz.map((c) => c.claimId),
    };
  return { claimId: null, reason: 'none', suggestions: [] };
}

export const MATCH_REASON_TEXT: Record<MatchReason, string> = {
  'az+name': 'Aktenzeichen and name in reference',
  az: 'Aktenzeichen in reference',
  'vsnr+name': 'VSNR and name in reference',
  vsnr: 'VSNR in reference',
  az_only: 'Short or date-like Aktenzeichen only — needs ATLAES confirmation',
  name_only: 'Name only — needs ATLAES confirmation',
  ambiguous: 'Several cases fit',
  'name+amount': 'Full name, and the amount of the verified decision',
  az_unknown: 'Aktenzeichen of no case of this firm',
  ref_unclear: 'A reference that cannot be read',
  conflict: 'The references contradict each other or the case',
  case_not_open: 'The case is closed or has a payment already',
  vsnr_only: 'VSNR only — needs ATLAES confirmation',
  vsnr_unknown: 'VSNR of no case of this firm',
  name_no_decision: 'Name fits — a verified decision is missing',
  name_other_amount: 'Name fits — the amount is not the decision’s',
  none: 'no VSNR or name in reference',
};
