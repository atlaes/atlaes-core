/**
 * Which GPR case an incoming credit belongs to (handover v1.2 ch. 07). Pure:
 * ./gpr-candidates.ts loads the cases, ./index.ts books.
 *
 * A credit is booked by itself only with the evidence the handover names:
 *
 *  - `az+name`: the firm's Aktenzeichen of exactly one open case, with the
 *    customer's full name beside it, and nothing in the text against it,
 *    also no further given name or surname;
 *  - `vsnr+name`: the VSNR of exactly one open case in the same way, and no
 *    Aktenzeichen, not even one that cannot be read (VSNR_WITH_NAME_BOOKS);
 *  - `name+amount` (NAME_RULE): nothing in the field for the reference but
 *    the full name of the customer, and a verified decision on that very case whose
 *    payable amount is the credit to the cent. With several people of that
 *    name every one of them needs a verified decision, and one amount fits.
 *
 * Everything else is a suggestion for a person: a VSNR alone or with only
 * the surname, an
 * Aktenzeichen without the name, a reference nobody knows, references that
 * contradict each other or the case, a case that is closed or has a payment
 * already. A reference in the text is never ignored in favour of the name.
 *
 * Other services keep ./match.ts: a credit those rules give to a
 * CompanyPension case stays there, and one that could be either is reviewed.
 */

import {
  compact,
  containsRef,
  isWeakRef,
  matchStatementLine,
  normalizeText,
  type MatchCandidate,
  type MatchReason,
} from './match';
import {
  hasReferenceText,
  hasSecondReference,
  hasUnclearReference,
  hasUnreadAz,
  plainDashes,
} from './unclear-reference';

/**
 * May an Aktenzeichen book a credit whose text does not name the customer?
 * Open question to the client; until it is answered a person looks.
 */
export const AZ_WITHOUT_NAME_BOOKS = false;

/**
 * May a VSNR with the customer's full name beside it book a credit? As
 * before the launch rules: they ask for a person where the VSNR is the only
 * evidence, and say nothing about this case. Question to the client.
 */
export const VSNR_WITH_NAME_BOOKS = true;

/**
 * May a credit be booked on name and amount when the field for the reference
 * holds nothing but the customer's name? On: the handover's rule for
 * "neither identifier present". Any other word, number or sign that cannot
 * be read stops it. Off: only an empty field is "no reference", and staff
 * get the case as a suggestion.
 */
export const NAME_RULE = { nameAloneIsNoReference: true };

export interface GprCandidate extends MatchCandidate {
  /** False: another service of ATLAES. */
  gpr: boolean;
  /** Why no new credit is booked on it by itself; null: an open case. */
  blocked: string | null;
  /**
   * What the verified decision on this case newly awards, in cents. Null:
   * none is published, or its amount is missing or unclear.
   */
  awardCents: number | null;
}

/** Kept with the line: what the decision was based on. */
export interface MatchEvidence {
  reason: MatchReason;
  /** One sentence for staff, without the text of the bank. */
  why: string;
  /** The cases compared, each with how its name fits and its award. */
  compared: { claimId: string; name: NameFit; awardEur: number | null }[];
}

export interface GprMatch {
  claimId: string | null;
  reason: MatchReason;
  suggestions: string[];
  evidence: MatchEvidence | null;
}

// ------------------------------------------------------------------ names

/**
 * `full`: first name and surname, complete, with nothing against them.
 * `unclear`: both are there, but with an initial, another middle name or a
 * further word that may belong to the name. `none`: not (completely) there.
 */
export type NameFit = 'full' | 'unclear' | 'none';

/** Words of a payment text that are not part of a name. */
const NOT_A_NAME = new Set(
  (
    'AZ AKTENZEICHEN UNSER IHR ZEICHEN VSNR VERSICHERUNGSNUMMER VERS NR NUMMER ' +
    'DRV DEUTSCHE RENTENVERSICHERUNG BUND LAND NORD SUED WEST OST MITTELDEUTSCHLAND ' +
    'KNAPPSCHAFT BAHN SEE KBS BAYERN HESSEN RHEINLAND WESTFALEN SCHWABEN ' +
    'BERLIN BRANDENBURG BADEN WUERTTEMBERG SAARLAND BRAUNSCHWEIG HANNOVER ' +
    'OLDENBURG BREMEN PFALZ ' +
    'ERSTATTUNG ERSTATTUNGEN BEITRAGSERSTATTUNG BEITRAGSERST BEITRAG BEITRAEGE ' +
    'RENTE RENTENBEITRAEGE ZAHLUNG AUSZAHLUNG UEBERWEISUNG GUTSCHRIFT BETRAG ' +
    'BESCHEID VOM FUER FUR VON AN AUS UND DER DIE DAS ZU SGB VI PAR ABS ' +
    'HERR HERRN FRAU MR MRS MS DR PROF NAME KUNDE MANDANT EUR EURO ' +
    'SVWZ EREF KREF MREF SEPA REF REFERENZ REFERENCE REFUND PENSION'
  ).split(' ')
);

/** A name in the spellings a bank uses: Müller, Mueller, Muller. */
export const spellings = (name: string): string[][] => {
  const words = (s: string) => normalizeText(s).trim().split(' ');
  const plain = words(name.normalize('NFD').replace(/[̀-ͯ]/g, ''));
  return [words(name), plain].filter((w) => w[0]);
};

/** Ends (exclusive) of every run of words from `at` that spells `name`. */
function endsOf(text: string[], at: number, name: string[][]): number[] {
  const wanted = new Set(name.map((w) => w.join('')));
  const longest = Math.max(...[...wanted].map((w) => w.length));
  const ends: number[] = [];
  let run = '';
  for (let i = at; i < text.length && run.length < longest; i++) {
    run += text[i];
    if (wanted.has(run)) ends.push(i + 1);
  }
  return ends;
}

const isWord = (t: string | undefined): t is string =>
  !!t && /^[A-Z]+$/.test(t);

/**
 * How the text names this person. Order, accents, spaces and hyphens do not
 * matter; further given names on file may be left out. `strict` also doubts
 * unknown words beside the name ("Maria Garcia Lopez" for Maria Garcia,
 * "Michael Paul" for Michael James); the name written twice is no doubt.
 */
export function nameFit(
  text: string,
  person: { firstName: string | null; lastName: string | null },
  strict = false
): NameFit {
  const given = (person.firstName ?? '').trim().split(/\s+/).filter(Boolean);
  const first = spellings(given[0] ?? '');
  const last = spellings(person.lastName ?? '');
  // An initial on file identifies nobody.
  if (!last.length || !first.length || first[0].join('').length < 2)
    return 'none';
  const further = new Set(
    given
      .slice(1)
      .flatMap((g) => spellings(g).flatMap((w) => [...w, w.join('')]))
  );
  const words = normalizeText(text).trim().split(' ');
  // Between the two names only the person's own further given names.
  const between = (from: number, to: number) =>
    words.slice(from, to).every((w) => further.has(w));
  const own = new Set([...first, ...last].flat());
  const beside = (i: number) => {
    const w = words[i];
    return isWord(w) && !NOT_A_NAME.has(w) && !further.has(w) && !own.has(w);
  };
  // Part of a compound name, or an initial, near a part of the other name:
  // it may be this person, and never decides anything.
  const anyLast = new Set(last.flat().filter((w) => w.length >= 2));
  const anyFirst = new Set(
    first.flat().flatMap((w) => (w.length >= 2 ? [w, w[0]] : [w]))
  );
  let seen = words.some(
    (w, i) =>
      anyLast.has(w) &&
      words
        .slice(Math.max(0, i - 4), i + 5)
        .some((x, j) => anyFirst.has(x) && Math.max(0, i - 4) + j !== i)
  );
  for (let a = 0; a < words.length; a++) {
    for (const [one, two] of [
      [first, last],
      [last, first],
    ])
      for (const end of endsOf(words, a, one))
        // Three words between them at most, and no number.
        for (let b = end; b <= end + 3 && b < words.length; b++) {
          if (b > end && !isWord(words[b - 1])) break;
          for (const stop of endsOf(words, b, two)) {
            seen = true;
            if (!between(end, b)) continue;
            if (strict && (beside(a - 1) || beside(stop))) continue;
            return 'full';
          }
        }
  }
  return seen ? 'unclear' : 'none';
}

/**
 * The text is made of the names of these people and nothing else, in the
 * spellings nameFit() knows. A letter of another script, or what a bank
 * writes for a character it cannot print, is something else.
 */
export function onlyNames(
  text: string,
  people: { firstName: string | null; lastName: string | null }[]
): boolean {
  if (/[^\p{Script=Latin}\p{M}\s.,;:/'’`´()+\-\u2010-\u2015]/u.test(text))
    return false;
  const words = normalizeText(text).trim().split(' ');
  const names = people
    .flatMap((p) => [
      ...(p.firstName ?? '').trim().split(/\s+/),
      p.lastName ?? '',
    ])
    .map(spellings)
    .filter((n) => n.length);
  const reached = new Set([0]);
  for (let at = 0; at < words.length; at++)
    if (reached.has(at))
      for (const n of names)
        for (const end of endsOf(words, at, n)) reached.add(end);
  return reached.has(words.length);
}

// ------------------------------------------------------------- references

const VSNR = /(?<!\d)\d{2}[\s.\-/]?\d{6}[\s.\-/]?[A-Z][\s.\-/]?\d{3}(?!\d)/g;

export interface TextReferences {
  /** VSNRs in the text, without spaces, dots and dashes. */
  vsnrs: string[];
  /** Anything written as an Aktenzeichen, as ./match.ts normalises it. */
  az: string[];
}

/**
 * The references a payment text carries: what stands behind "AZ", and
 * numbers in the firm's form (06393-26), also with zeroes in front
 * (000000000000000000-06393-26). Found whether or not a case has them.
 */
export function referencesIn(text: string): TextReferences {
  const upper = plainDashes(text).toUpperCase();
  const vsnrs = [...upper.matchAll(VSNR)].map((m) => compact(m[0]));
  const az = new Set<string>();
  const rest = upper.replace(VSNR, ' ');
  for (const m of rest.matchAll(/(?<!\d)\d{5}\s?[-/]\s?\d{2}(?!\d)/g))
    az.add(normalizeText(m[0]));
  for (const m of rest.matchAll(
    /(?<![A-Z])(?:A\.?\s?Z\.?|AKTENZEICHEN)\s*[:.]?\s*((?:0{6,}[-/ ]\s?)?[A-Z0-9][A-Z0-9\-/.]*)/g
  )) {
    const ref = normalizeText(m[1].replace(/^0{6,}[-/ ]\s?/, ''));
    if (/\d/.test(ref)) az.add(ref);
  }
  return { vsnrs: [...new Set(vsnrs)], az: [...az] };
}

// --------------------------------------------------------------- decision

const eur = (cents: number | null) => (cents == null ? null : cents / 100);

/** The rule for one credit. `amountCents`: what came in. */
export function matchGprCredit(
  line: { reference: string; payer: string; amountCents: number },
  candidates: GprCandidate[]
): GprMatch {
  const text = line.reference;
  const all = matchStatementLine(line.reference, candidates, line.payer);
  const other = (id: string | null) =>
    candidates.some((c) => c.claimId === id && !c.gpr);
  // Another service: its own rules, unchanged.
  if (
    other(all.claimId) ||
    !candidates.some((c) => c.gpr) ||
    (all.suggestions.length > 0 && all.suggestions.every(other))
  )
    return { ...all, evidence: null };

  const whole = `${line.reference} ${line.payer}`;
  const norm = normalizeText(whole);
  const refs = referencesIn(whole);
  const compared = new Map<string, MatchEvidence['compared'][number]>();
  const fit = (c: GprCandidate, strict = false): NameFit => {
    const name = nameFit(text, c, strict);
    compared.set(c.claimId, {
      claimId: c.claimId,
      name,
      awardEur: eur(c.awardCents),
    });
    return name;
  };
  const answer = (
    reason: MatchReason,
    why: string,
    cases: GprCandidate[],
    book: GprCandidate | null = null
  ): GprMatch => {
    for (const c of cases) if (!compared.has(c.claimId)) fit(c);
    const suggestions = [...new Set(cases.map((c) => c.claimId))];
    return {
      claimId: book?.claimId ?? null,
      reason,
      suggestions: book ? [] : suggestions,
      evidence: {
        reason,
        why,
        compared: [...compared.values()].filter(
          (c) => suggestions.includes(c.claimId) || c.claimId === book?.claimId
        ),
      },
    };
  };

  /** Customers with another name whom the text names in full. */
  const otherNamed = (c: GprCandidate) => {
    const fullName = (x: GprCandidate) =>
      `${x.firstName ?? ''} ${x.lastName ?? ''}`;
    return candidates.filter(
      (x) =>
        x !== c &&
        nameFit(text, x, true) === 'full' &&
        nameFit(fullName(x), c) === 'none' &&
        nameFit(fullName(c), x) === 'none'
    );
  };
  const readVsnrs = refs.vsnrs.map((v) =>
    v.replace(/^(..)(.{6})(.)/, '$1 $2 $3 ')
  );

  // Also written with other spaces than referencesIn() knows.
  const letters = compact(whole);
  const byVsnr = candidates.filter((c) => {
    const own = c.vsnr ? compact(c.vsnr) : '';
    return own.length >= 10 && letters.includes(own);
  });
  const weak = candidates.filter(
    (c) =>
      isWeakRef(c.lawFirmRef) && norm.includes(normalizeText(c.lawFirmRef!))
  );
  const byAz = candidates.filter((c) =>
    isWeakRef(c.lawFirmRef)
      ? weak.includes(c) && (byVsnr.includes(c) || fit(c) === 'full')
      : containsRef(norm, c.lawFirmRef)
  );
  // A short number that also stands behind "AZ" is a reference; one that
  // only turns up somewhere is none.
  const known = (ref: string) =>
    byAz.some((c) => {
      const own = normalizeText(c.lawFirmRef!);
      return ref === own || ref.includes(own) || own.includes(ref);
    });
  const unknown = refs.az.filter((ref) => !known(ref));

  if (byAz.length || refs.az.length) {
    const found = [...byAz, ...byVsnr];
    if (!byAz.length && !byVsnr.length && weak.length === 1)
      return answer(
        'az_only',
        'Only a short number of the text fits the Aktenzeichen.',
        weak
      );
    if (!byAz.length)
      return answer(
        'az_unknown',
        'The text has an Aktenzeichen that belongs to no case of this firm.',
        found
      );
    if (byAz.length > 1 || unknown.length)
      return answer(
        'conflict',
        byAz.length > 1
          ? 'The text fits the Aktenzeichen of more than one case.'
          : 'The text has a second Aktenzeichen that belongs to no case.',
        found
      );
    const [c] = byAz;
    const vsnr = c.vsnr ? compact(c.vsnr) : null;
    if (
      byVsnr.some((v) => v.claimId !== c.claimId) ||
      (vsnr && refs.vsnrs.some((v) => v !== vsnr))
    )
      return answer(
        'conflict',
        'Aktenzeichen and VSNR of the text do not belong to the same case.',
        found
      );
    if (hasSecondReference(whole, [c.lawFirmRef!, ...readVsnrs]))
      return answer(
        'ref_unclear',
        'Beside the Aktenzeichen the text has another reference that cannot be read.',
        found
      );
    const others = otherNamed(c);
    if (others.length)
      return answer(
        'conflict',
        'The Aktenzeichen fits, but the text names another customer.',
        [c, ...others]
      );
    if (c.blocked) return answer('case_not_open', c.blocked, [c]);
    const name = fit(c, true);
    if (name === 'full')
      return answer(
        'az+name',
        'The Aktenzeichen and the full name of the customer are in the text.',
        [c],
        c
      );
    if (name === 'none' && AZ_WITHOUT_NAME_BOOKS)
      return answer('az', 'The Aktenzeichen is in the text.', [c], c);
    return answer(
      'az_only',
      name === 'unclear'
        ? 'The Aktenzeichen fits, but the name in the text is not clearly the customer’s.'
        : 'The Aktenzeichen fits, but the text does not have the customer’s full name.',
      [c]
    );
  }

  if (refs.vsnrs.length || byVsnr.length) {
    if (byVsnr.length > 1)
      return answer(
        'ambiguous',
        'The VSNR belongs to more than one case.',
        byVsnr
      );
    if (!byVsnr.length)
      return answer(
        'vsnr_unknown',
        'The text has a VSNR that no case has.',
        []
      );
    const [c] = byVsnr;
    if (refs.vsnrs.length > 1)
      return answer(
        'conflict',
        'The text has a second VSNR that does not belong to this case.',
        byVsnr
      );
    if (c.gpr && VSNR_WITH_NAME_BOOKS && fit(c, true) === 'full') {
      if (hasUnreadAz(whole, [...readVsnrs, c.vsnr!]))
        return answer(
          'ref_unclear',
          'Beside the VSNR the text has another reference that cannot be read.',
          byVsnr
        );
      const others = otherNamed(c);
      if (others.length)
        return answer(
          'conflict',
          'The VSNR fits, but the text names another customer.',
          [c, ...others]
        );
      if (c.blocked) return answer('case_not_open', c.blocked, [c]);
      return answer(
        'vsnr+name',
        'The VSNR and the full name of the customer are in the text.',
        [c],
        c
      );
    }
    // A matching amount is not enough either.
    return answer(
      'vsnr_only',
      'Only the VSNR points to this case; a person confirms it.',
      byVsnr
    );
  }

  // Everyone the text may mean: also closed cases and other services.
  const named = candidates.filter((c) => fit(c, true) !== 'none');
  if (!named.length)
    return weak.length
      ? answer(
          weak.length === 1 ? 'az_only' : 'ambiguous',
          'Only a short number of the text fits the Aktenzeichen.',
          weak
        )
      : { claimId: null, reason: 'none', suggestions: [], evidence: null };
  const stays = (reason: MatchReason, why: string) =>
    answer(reason, why, named);
  const several = named.length > 1;
  if (weak.some((c) => !named.includes(c)))
    return answer(
      'conflict',
      'The name and a short number of the text belong to different cases.',
      [...named, ...weak]
    );
  const names = named.flatMap((c) => [c.firstName ?? '', c.lastName ?? '']);
  if (
    (NAME_RULE.nameAloneIsNoReference
      ? !onlyNames(text, named)
      : hasReferenceText(text)) ||
    hasUnclearReference(text, names) ||
    hasSecondReference(line.payer, [])
  )
    return stays(
      'ref_unclear',
      'The text has more than the name, and it leads to no case. So name and amount do not decide.'
    );
  if (named.some((c) => compared.get(c.claimId)!.name !== 'full'))
    return stays(
      several ? 'ambiguous' : 'name_only',
      'The name in the text is not clearly the customer’s.'
    );
  const notOpen = named.find((c) => c.blocked || !c.gpr);
  if (notOpen)
    return stays(
      several ? 'ambiguous' : 'case_not_open',
      notOpen.blocked ?? 'The customer also has a case of another service.'
    );
  if (named.some((c) => c.awardCents == null))
    return stays(
      'name_no_decision',
      several
        ? 'Several cases have this name, and not all have a verified decision.'
        : 'There is no verified decision to compare the amount with.'
    );
  const fits = named.filter((c) => c.awardCents === line.amountCents);
  if (fits.length !== 1)
    return stays(
      fits.length ? 'ambiguous' : 'name_other_amount',
      fits.length
        ? 'Several cases have this name and this amount.'
        : 'The credit is not the amount of the verified decision.'
    );
  return answer(
    'name+amount',
    several
      ? 'Several cases have this name, all with a verified decision; only one awards this amount.'
      : 'The full name, and the amount of the verified decision to the cent.',
    named,
    fits[0]
  );
}
