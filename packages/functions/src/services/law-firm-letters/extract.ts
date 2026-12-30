/**
 * Return channel, pure part: read a DRV letter's OCR text and decide where
 * it belongs. No I/O; the service supplies the text and the firm's cases.
 *
 *  - extractLetterFields: VSNR(s), file numbers shaped 12345-YY, the
 *    addressee name and the letter date. An Aktenzeichen in another format
 *    is found by matchLetter, which knows the ones the firm saved.
 *  - classifyLetter: refund decision / request for documents / rejection /
 *    other, by simple keyword rules. A hint for ATLAES, never a trigger.
 *  - matchLetter: one case confirmed by two of AZ, VSNR and name without
 *    contradicting evidence, or a reason for the reconciliation queue. One
 *    detail alone never matches.
 */

import type {
  LetterExtraction,
  LetterMatchMethod,
  LetterMatchReason,
  LetterType,
} from '../../drizzle/schema/law-firm-letters';
import { compact, containsRef, normalizeText } from '../statement-import/match';

// 2-digit area + 6-digit birth date + birth-name initial + 2-digit serial
// + check digit; usually printed "65 170839 J 003" or run together.
const VSNR_PATTERN =
  /\b(\d{2})\s{0,2}(\d{6})\s{0,2}([A-Z])\s{0,2}(\d{2})\s?(\d)\b/g;
const AZ_PATTERN = /\b(\d{5}-\d{2})\b/g;
const USUAL_AZ = /^\d{5}-\d{2}$/;

const MONTHS: Record<string, number> = {
  januar: 1,
  jaenner: 1,
  februar: 2,
  maerz: 3,
  april: 4,
  mai: 5,
  juni: 6,
  juli: 7,
  august: 8,
  september: 9,
  oktober: 10,
  november: 11,
  dezember: 12,
};

/** Lower case, umlauts spelled out, whitespace collapsed. */
export function foldText(s: string): string {
  return s
    .replace(/[äÄ]/g, 'ae')
    .replace(/[öÖ]/g, 'oe')
    .replace(/[üÜ]/g, 'ue')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const pad = (n: number) => String(n).padStart(2, '0');

function isoDate(d: number, m: number, y: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// "12.09.2026", "12. September 2026" (folded text)
const DATE_IN_TEXT =
  /(\d{1,2})\.\s?(?:(\d{1,2})\.\s?(\d{4}|\d{2})\b|\s?([a-z]+)\s+(\d{4})\b)/g;

function datesIn(folded: string): Array<{ iso: string; index: number }> {
  const out: Array<{ iso: string; index: number }> = [];
  for (const m of folded.matchAll(DATE_IN_TEXT)) {
    const d = Number(m[1]);
    let iso: string | null = null;
    if (m[2]) iso = isoDate(d, Number(m[2]), Number(m[3]));
    else if (m[4] && MONTHS[m[4]]) iso = isoDate(d, MONTHS[m[4]], Number(m[5]));
    if (iso) out.push({ iso, index: m.index ?? 0 });
  }
  return out;
}

/**
 * The letter date: a labelled "Datum", else "<Ort>, den <date>", else the
 * first date near the top that is not a birth date.
 */
export function extractLetterDate(text: string): string | null {
  const folded = foldText(text);
  const all = datesIn(folded);
  if (!all.length) return null;
  const labelled = all.find((d) =>
    /datum\W{0,6}$/.test(folded.slice(Math.max(0, d.index - 12), d.index))
  );
  if (labelled) return labelled.iso;
  const placed = all.find((d) =>
    /[a-z], (den )?$/.test(folded.slice(Math.max(0, d.index - 8), d.index))
  );
  if (placed) return placed.iso;
  const top = all.find(
    (d) =>
      d.index < 2000 &&
      !/geb(oren|\.|urtsdatum)/.test(
        folded.slice(Math.max(0, d.index - 20), d.index)
      )
  );
  return top?.iso ?? null;
}

const PERSON = "[A-Za-zÀ-ÿ' .-]{3,80}";
/** The firm's own lines in the address block, never the client. */
const FIRM_LINE = /rechtsanw|kanzlei|vividius|chudoba/i;

/**
 * "Betr.: Herr Max Muster": who the letter is about when it is addressed to
 * the firm. The OCR may put label, title and name on lines of their own.
 */
function extractSubject(lines: string[]): string | null {
  const at = lines.findIndex((l) => /^betr(?:\.|eff)?\s*:/i.test(l));
  if (at === -1) return null;
  const block = lines
    .slice(at, at + 5)
    .join('\n')
    .replace(/^betr(?:\.|eff)?\s*:\s*/i, '');
  const title = /^(?:herrn?|frau)\s+/i.exec(block);
  if (!title) return null;
  const name = block
    .slice(title[0].length)
    .replace(/\bwohnhaft(?: in)?\b/gi, '\n')
    .split(/\n|,|\bgeb\b/)
    .map((l) => l.trim())
    .find(Boolean);
  return name && new RegExp(`^${PERSON}$`).test(name) ? name : null;
}

/**
 * The client: the "Betr.:" person, the labelled insured person, or the
 * addressee ("Herrn\nAnita Sharma") unless that is the law firm.
 */
export function extractName(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/[*#_|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        // "Frau Maria Weber, c/o Joseph Okafor" names Maria Weber.
        .replace(/(\S)\s*,?\s*\bc\/o\b.*$/i, '$1')
    )
    .filter(Boolean);
  const subject = extractSubject(lines);
  if (subject) return subject;
  const person = new RegExp(`^${PERSON}$`);
  for (let i = 0; i < lines.length; i++) {
    const labelled =
      /^(?:versicherte[rn]?|name der versicherten person|name)\s*:\s*(.{3,80})$/i.exec(
        lines[i]
      );
    if (labelled) return labelled[1].trim();
    const next = lines[i + 1];
    if (/^(herrn?|frau)$/i.test(lines[i]) && next) {
      // "Frau / Katja Chudoba / Vividius Rechtsanwälte": sent to the firm.
      const toFirm =
        FIRM_LINE.test(next) ||
        (FIRM_LINE.test(lines[i + 2] ?? '') && !/^c\/o\b/i.test(lines[i + 2]));
      if (person.test(next) && !toFirm) return next;
      continue;
    }
    const inline = new RegExp(`^(?:herrn?|frau)\\s+(${PERSON})$`, 'i').exec(
      lines[i]
    );
    if (inline && !FIRM_LINE.test(inline[1])) return inline[1].trim();
  }
  return null;
}

export function extractLetterFields(text: string): LetterExtraction {
  const vsnr = new Set<string>();
  for (const m of text.toUpperCase().matchAll(VSNR_PATTERN)) {
    vsnr.add(`${m[1]}${m[2]}${m[3]}${m[4]}${m[5]}`);
  }
  const az = new Set<string>();
  for (const m of text.matchAll(AZ_PATTERN)) az.add(m[1]);
  return {
    vsnr: [...vsnr],
    az: [...az],
    name: extractName(text),
    letterDate: extractLetterDate(text),
  };
}

// Phrase lists, matched against `foldText` output (lower case, "ae" for "ä",
// single spaces). To teach a new wording, add one entry to its list. Written
// from known DRV phrasing, not yet checked against a larger set of scans.

/** Up to `n` characters of one sentence; dots in dates and "Abs. 1" pass. */
const within = (n: number) => `(?:[^.]|(?<=\\d)\\.|\\.(?=\\s?\\d)){0,${n}}`;
const anyOf = (phrases: string[], flags?: string) =>
  new RegExp(phrases.map((p) => `(?:${p})`).join('|'), flags);

/** The letter refuses the refund, or takes an earlier decision back. */
const REJECTION_PHRASES = [
  '\\babgelehnt\\b',
  '\\bablehnung\\b',
  '\\blehnen wir\\b.{0,60}\\bab\\b',
  'nicht (?:ent)?sprochen werden',
  `\\bantrag\\b${within(100)}\\bnicht ${within(30)}(?:entsprechen|entsprochen|stattgeben|stattgegeben)\\b`,
  '\\bzurueckgewiesen\\b',
  `\\bweisen wir\\b${within(100)}\\bzurueck\\b`,
  `\\bvoraussetzungen\\b${within(140)}\\bnicht (?:mehr )?(?:erfuellt|gegeben|vor|vorliegen)\\b`,
  'kein(?:en)? anspruch auf (?:\\w+ ){0,3}(?:beitrags)?erstattung',
  `\\banspruch auf (?:\\w+ ){0,3}(?:beitrags)?erstattung\\b${within(40)}\\b(?:besteht|haben sie|ergibt sich|steht ihnen)\\b${within(40)}\\bnicht\\b`,
  '\\berstattungsanspruch besteht (?:\\w+ ){0,3}nicht\\b',
  'nicht erstattet werden',
  `erstattung (?:ist|kommt|waere)\\b${within(60)}\\bnicht (?:moeglich|zulaessig|in betracht)`,
  `\\b(?:ist|kommt|waere) (?:\\w+ ){0,3}(?:beitrags)?erstattung\\b${within(40)}\\bnicht (?:moeglich|zulaessig|in betracht)`,
  // Revocation of an earlier decision.
  `\\b(?:wir heben|heben wir)\\b${within(160)}\\bauf\\b`,
  `\\b(?:wir nehmen|nehmen wir)\\b${within(60)}\\bbescheid\\b${within(100)}\\bzurueck\\b`,
  `\\bbescheid\\b${within(120)}\\b(?:aufgehoben|widerrufen|zurueckgenommen)\\b`,
];

/** The word "Erstattungsbetrag", but nothing is paid. */
const NO_AMOUNT_PHRASES = [
  '\\bkein(?:en)? erstattungsbetrag\\b',
  `\\berstattungsbetrag (?:steht|ergibt sich|besteht|errechnet sich)\\b${within(60)}\\bnicht\\b`,
  `\\b(?:steht|ergibt sich|besteht)\\b${within(40)}\\berstattungsbetrag\\b${within(30)}\\bnicht\\b`,
  '\\berstattungsbetrag\\b\\D{0,40}(?<![\\d.,])(?:0,00\\b|0(?:,-+)? ?(?:eur|€)|(?<=(?:eur|euro|€) ?)0(?![\\d.,]*\\d))',
];

/** Titles and sentences that make a letter a refund decision. */
const REFUND_DECISION_PHRASES = [
  'bescheid (?:ueber|zur|zu ihrem antrag auf) (?:die )?(?:beitrags)?erstattung',
  'erstattungsbescheid',
  'beitragserstattung\\s*-?\\s*bescheid',
  'erstatten wir ihnen',
  'erstattungsbetrag',
];

/**
 * Grants without such a title. Not enough for a refund decision, but a
 * letter that also refuses something is then no plain rejection.
 */
const GRANT_PHRASES = [
  `\\bantrag\\b${within(100)}\\bwird (?:\\w+ ){0,2}?(?<!nicht )entsprochen\\b`,
  '\\bwerden ihnen (?:(?!\\bnicht\\b|\\. [a-z]).){0,120}\\berstattet\\b',
];

const REJECTION = anyOf(REJECTION_PHRASES);
const NO_AMOUNT = anyOf(NO_AMOUNT_PHRASES);
const REFUND_DECISION = anyOf(REFUND_DECISION_PHRASES);
const GRANT = anyOf(GRANT_PHRASES);
const DOCUMENT_REQUEST =
  /bitte (senden|reichen|schicken|uebersenden|legen) sie|benoetigen wir|fehlende unterlagen|unterlagen fehlen|\brueckfrage\b|\banforderung\b|reichen sie .{0,60}\bein\b|bitten wir (sie )?um (die )?(uebersendung|zusendung|vorlage)/;

/** For staff: the text refuses something, whatever else it says. */
export function hasRejectionWording(text: string): boolean {
  const t = foldText(text);
  return REJECTION.test(t) || NO_AMOUNT.test(t);
}

export function classifyLetter(text: string): LetterType {
  const t = foldText(text);
  const rejects = REJECTION.test(t);
  const noAmount = NO_AMOUNT.test(t);
  const grants = REFUND_DECISION.test(
    t.replace(anyOf(NO_AMOUNT_PHRASES, 'g'), ' ')
  );
  // A negative sentence alone does not decide (handover ch. 06): a partial
  // award, or a rejection titled like a decision. Staff have to read it.
  if ((rejects || noAmount) && grants) return 'other';
  if (rejects) return GRANT.test(t) ? 'other' : 'rejection';
  if (grants) return 'refund_decision';
  if (DOCUMENT_REQUEST.test(t)) return 'document_request';
  return 'other';
}

export interface LetterCandidate {
  claimId: string;
  firstName: string | null;
  lastName: string | null;
  birthName: string | null;
  vsnr: string | null;
  svNummer: string | null;
  lawFirmRef: string | null;
  formerNames?: string | null;
  /** Survivor claim: the deceased insured person the DRV writes about. */
  insured?: {
    firstName?: string | null;
    lastName?: string | null;
    birthName?: string | null;
    formerNames?: string | null;
    svNummer?: string | null;
  } | null;
}

export interface LetterMatch {
  claimId: string | null;
  method: LetterMatchMethod | null;
  reason: LetterMatchReason;
  /** Cases ATLAES should look at first (queue only). */
  candidates: string[];
}

const caseVsnr = (c: LetterCandidate) =>
  [c.vsnr, c.svNummer, c.insured?.svNummer]
    .map((v) => (v ? compact(v) : ''))
    .filter((v) => v.length >= 10);

const TITLES = new Set(['DR', 'PROF', 'DIPL', 'ING', 'HERR', 'HERRN', 'FRAU']);

/** The label of the file number the DRV quotes back to the firm. */
const AZ_LABEL = /ihre?s?\s+zeichen|ihr\s+az\b|ihre\s+nachricht/i;

/** Every file number after "Ihr Zeichen:", on its line or the next one. */
function quotedAz(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const azIn = (l: string) => [...l.matchAll(AZ_PATTERN)].map((m) => m[1]);
  return lines.flatMap((line, i) => {
    const label = AZ_LABEL.exec(line);
    if (!label) return [];
    const same = line.slice(label.index);
    return /\d/.test(same) ? azIn(same) : azIn(lines[i + 1] ?? '');
  });
}

/** Name words; "Müller", "Mueller" and "Muller" come out the same. */
function nameWords(s: string | null | undefined): string[] {
  return normalizeText(s ?? '')
    .replace(/([AOU])E/g, '$1')
    .trim()
    .split(' ')
    .filter((w) => w.length > 1);
}

const PARTICLES = new Set(
  'VAN VON DER DEN DE DEL DA DOS DAS DI LA LE EL AL BIN ZU'.split(' ')
);

/** One letter wrong, missing or added; short words have to be exact. */
function oneLetterOff(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length < 4 || l.length - s.length > 1) return false;
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(s.length === l.length ? i + 1 : i) === l.slice(i + 1);
}

interface Person {
  first: string[];
  /** Current, birth and former surnames, each as its words. */
  surnames: string[][];
}

/** Who a letter on this case may name. */
function personsOf(c: LetterCandidate): Person[] {
  return [c, c.insured]
    .map((p) => ({
      first: nameWords(p?.firstName),
      surnames: [
        p?.lastName,
        p?.birthName,
        ...(p?.formerNames ?? '').split(/[,;/]|\bund\b|\band\b/i),
      ]
        .map(nameWords)
        .filter((w) => w.length > 0),
    }))
    .filter((p) => p.surnames.length > 0);
}

const surnameIn = (words: string[], p: Person) =>
  p.surnames.find((s) => s.every((w) => words.includes(w)));

/** First name and full surname next to each other somewhere in the letter. */
function fullNameIn(words: string[], p: Person): boolean {
  return p.surnames.some((s) =>
    words.some((_, i) => {
      const near = words.slice(i, i + s.length + p.first.length + 1);
      return (
        s.every((w) => near.includes(w)) &&
        p.first.some((w) => !s.includes(w) && near.includes(w))
      );
    })
  );
}

/**
 * The name read from the letter can be this person. `lenient` (Aktenzeichen
 * and VSNR both fit) also accepts one misread letter per word.
 */
function canBe(letterName: string[], p: Person, lenient: boolean): boolean {
  const same = lenient
    ? oneLetterOff
    : (a: string, b: string): boolean => a === b;
  const has = (w: string) => letterName.some((l) => same(l, w));
  const firstFits = p.first.some(has);
  return p.surnames.some((s) => {
    if (s.every(has)) {
      const rest = letterName.filter(
        (l) => !TITLES.has(l) && !s.some((w) => same(l, w))
      );
      return !rest.length || !p.first.length || firstFits;
    }
    // One of two surnames ("Maria Garcia" for "Garcia Lopez").
    const main = s.filter((w) => !PARTICLES.has(w));
    return firstFits && main.length > 1 && main.some((w) => has(w));
  });
}

/** "Ansprechpartner", "Ansprechpartnerin", "Ansprechpartner/in", "(in)" … */
const OR_IN = '(?:\\s?[/:(-]{0,2}\\s?in\\)?)?';
/** Labels of the clerk's name (folded text). Add new ones here. */
const CLERK_LABELS = [
  'auskunft erteilt',
  'bearbeitet von',
  `ansprechpartner${OR_IN}`,
  `(?:sach)?bearbeiter${OR_IN}`,
  'sachbearbeitung',
  'es schreibt ihnen',
  'ihr kontakt',
  'zustaendig(?: ist)?',
];
/** Headers of the unit; a clerk may stand below, but so may an address. */
const UNIT_HEADERS = ['dezernat', 'sachgebiet', 'team'];
/** Lines of a contact block. */
const CONTACT_LINES = [
  'tel(?:efon)?',
  'durchwahl',
  '(?:tele)?fax',
  'e-?mail',
  'zimmer',
  'raum',
];
const CLERK_LABEL = new RegExp(`\\b(?:${CLERK_LABELS.join('|')})(?![a-z])`);
/** The label with nothing after it: its value is on the next line. */
const CLERK_LABEL_OPEN = new RegExp(
  `\\b(?:${CLERK_LABELS.join('|')})(?: ist)?\\s*:?\\s*$`
);
const UNIT_HEADER = new RegExp(`^(?:${UNIT_HEADERS.join('|')})\\b.{0,30}$`);
const CONTACT_LINE = new RegExp(`^(?:${CONTACT_LINES.join('|')})(?![a-z])`);

/**
 * The name read from the letter is labelled as the office's clerk. Where
 * the layout alone could also be an address block (below a unit header or a
 * phone line), only a bare surname counts: an addressee has a first name.
 */
function isClerk(letterName: string, text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => foldText(l.replace(/[*#_|]/g, ' ')).trim())
    .filter(Boolean);
  const name = foldText(letterName).trim();
  const at = lines.findIndex((l) => l.includes(name));
  if (at === -1) return false;
  if (CLERK_LABEL.test(lines[at])) return true;
  const top = /^(herrn?|frau)$/.test(lines[at - 1] ?? '') ? at - 1 : at;
  const above = lines[top - 1] ?? '';
  if (CLERK_LABEL_OPEN.test(above)) return true;

  const surnameOnly =
    name
      .split(' ')
      .filter((w) => !TITLES.has(w.replace(/\./g, '').toUpperCase())).length ===
    1;
  if (!surnameOnly) return false;
  const header = CONTACT_LINE.test(above) ? (lines[top - 2] ?? '') : above;
  if (CLERK_LABEL_OPEN.test(header) || UNIT_HEADER.test(header)) return true;
  return (
    /^name\s*:/.test(lines[at]) &&
    [above, lines[at + 1] ?? ''].some((l) => CONTACT_LINE.test(l))
  );
}

/**
 * The letter names someone else: not the client (or the insured person) in
 * any of their names. A name that shares no surname with the case is
 * ignored when it is the clerk's (or Aktenzeichen and VSNR both fit) and
 * the client's full name stands elsewhere in the letter.
 */
function namesSomeoneElse(
  letterName: string | null,
  words: string[],
  persons: Person[],
  lenient: boolean,
  clerk: boolean
): boolean {
  const name = nameWords(letterName);
  if (!name.length || !persons.length) return false;
  if (persons.some((p) => canBe(name, p, lenient))) return false;
  const relative = persons.some((p) =>
    p.surnames.some((s) => s.some((w) => !PARTICLES.has(w) && name.includes(w)))
  );
  return (
    relative ||
    !(lenient || clerk) ||
    !persons.some((p) => fullNameIn(words, p))
  );
}

/** The same person twice: a shared VSNR and the same name. */
function samePerson(a: LetterCandidate, b: LetterCandidate): boolean {
  const name = (c: LetterCandidate) =>
    nameWords(`${c.firstName ?? ''} ${c.lastName ?? ''}`).join(' ');
  return (
    caseVsnr(a).some((v) => caseVsnr(b).includes(v)) &&
    !!name(a) &&
    name(a) === name(b)
  );
}

/**
 * The letter names the person of another case of the firm: as the name read
 * from it, or anywhere in full unless both numbers fit the picked case.
 * People the picked case also covers (same name, survivor) do not count.
 */
function namesOtherCase(
  readName: string[],
  words: string[],
  pick: { persons: Person[]; az: boolean; vsnr: boolean },
  other: { persons: Person[] }
): boolean {
  const covered = (name: string[]) =>
    pick.persons.some(
      (p) =>
        canBe(name, p, false) &&
        p.surnames.some((s) => s.every((w) => name.includes(w)))
    );
  if (readName.length && !covered(readName))
    if (other.persons.some((p) => canBe(readName, p, false))) return true;
  if (pick.az && pick.vsnr) return false;
  return other.persons.some(
    (p) =>
      fullNameIn(words, p) &&
      !p.surnames.some((s) => covered([...p.first, ...s]))
  );
}

/**
 * Files a letter only when one case is confirmed by two of Aktenzeichen,
 * VSNR and name (any surname of the person counts once), no other case of
 * the firm is identified in it, and nothing contradicts it. Everything else
 * waits for ATLAES with the cases as suggestions (handover v1.2, ch. 05
 * "Match the case").
 */
export function matchLetter(
  text: string,
  fields: LetterExtraction,
  candidates: LetterCandidate[]
): LetterMatch {
  const words = nameWords(text);
  const compactText = compact(text);
  const normText = normalizeText(text);
  const quoted = quotedAz(text);
  const readName = nameWords(fields.name);
  const clerk = !!fields.name && isClerk(fields.name, text);
  const queue = (
    reason: LetterMatchReason,
    cs: LetterCandidate[]
  ): LetterMatch => ({
    claimId: null,
    method: null,
    reason,
    candidates: cs.map((c) => c.claimId),
  });

  const evidence = candidates.map((c) => {
    const ref = c.lawFirmRef?.trim() || null;
    const known = caseVsnr(c);
    const persons = personsOf(c);
    const az =
      !!ref &&
      (USUAL_AZ.test(ref)
        ? fields.az.includes(ref)
        : containsRef(normText, ref));
    const vsnr = known.some((v) => compactText.includes(v));
    const foreignVsnr = fields.vsnr.filter(
      (v) => !known.some((k) => v.includes(k) || k.includes(v))
    );
    const otherName = namesSomeoneElse(
      fields.name,
      words,
      persons,
      az && vsnr,
      clerk
    );
    const name = !otherName && persons.some((p) => !!surnameIn(words, p));
    return {
      c,
      az,
      vsnr,
      name,
      otherName,
      persons,
      conflict:
        otherName ||
        // Without a VSNR on the case a single one may be news; it is no
        // evidence for the case either way.
        foreignVsnr.length > (known.length ? 0 : 1) ||
        (!!ref && quoted.some((q) => q !== ref && !(az && ref.includes(q)))),
      score: Number(az) + Number(vsnr) + Number(name),
    };
  });
  const strong = evidence.filter((e) => e.az || e.vsnr);
  const cases = (es: typeof evidence) => es.map((e) => e.c);

  let pick = strong.length === 1 ? strong[0] : null;
  if (strong.length > 1) {
    // Only two cases of the same person: the file number tells them apart.
    const byAz = strong.filter((e) => e.az);
    if (
      byAz.length === 1 &&
      strong.every((e) => e === byAz[0] || samePerson(e.c, byAz[0].c))
    )
      pick = byAz[0];
    else {
      const split =
        byAz.length > 0 &&
        strong.some((e) => e.vsnr) &&
        !strong.some((e) => e.az && e.vsnr);
      return queue(split ? 'conflict' : 'ambiguous', cases(strong));
    }
  }
  if (pick) {
    const other = evidence.filter(
      (e) => e !== pick && namesOtherCase(readName, words, pick!, e)
    );
    if (other.length) return queue('name_conflict', cases([pick, ...other]));
    if (pick.score >= 2 && !pick.conflict) {
      const method = !pick.az ? 'vsnr_name' : pick.vsnr ? 'az_vsnr' : 'az_name';
      return {
        claimId: pick.c.claimId,
        method,
        reason: method,
        candidates: [],
      };
    }
    return queue(
      pick.otherName
        ? 'name_conflict'
        : pick.conflict
          ? 'conflict'
          : pick.az
            ? 'az_only'
            : 'vsnr_without_name',
      cases(strong)
    );
  }

  const byName = evidence.filter(
    (e) =>
      e.name &&
      e.persons.some(
        (p) =>
          !!surnameIn(words, p) &&
          p.first.length > 0 &&
          p.first.every((w) => words.includes(w))
      )
  );
  if (byName.length)
    return queue(
      byName.length === 1 ? 'name_only' : 'ambiguous',
      cases(byName)
    );
  return queue('none', []);
}

export const LETTER_TYPE_LABELS: Record<LetterType, string> = {
  refund_decision: 'Refund decision',
  document_request: 'Request for documents',
  rejection: 'Rejection',
  other: 'Other letter',
};

export const MATCH_REASON_LABELS: Record<LetterMatchReason, string> = {
  vsnr_name: 'VSNR and name',
  az_name: 'Aktenzeichen and name',
  az_vsnr: 'Aktenzeichen and VSNR',
  az: 'Aktenzeichen only (old rule)',
  az_only: 'Aktenzeichen found, but no name or VSNR confirms the case',
  name_conflict: 'Aktenzeichen or VSNR fits, but the letter names someone else',
  vsnr_without_name: 'VSNR found, but the client name is not in the letter',
  name_only: 'Only the client name fits — needs confirmation',
  ambiguous: 'Several cases fit',
  conflict: 'The letter carries a number that does not belong to this case',
  none: 'No VSNR, Aktenzeichen or client name found',
  ocr_failed: 'The file could not be read',
  known_case: 'Handed in as the decision of this case; checked there',
  known_case_unconfirmed:
    'Handed in for this case, but nothing in the letter confirms it',
};

/**
 * Whether a decision read from its file is about this case: the name and
 * the insurance number as printed. Null: not printed, or not on the case.
 */
export function identityFits(
  c: LetterCandidate,
  read: { name?: string | null; vsnr?: string | null }
): { name: boolean | null; vsnr: boolean | null } {
  const name = nameWords(read.name);
  const persons = personsOf(c);
  const known = caseVsnr(c);
  const vsnr = read.vsnr ? compact(read.vsnr) : '';
  return {
    name:
      name.length && persons.length
        ? persons.some((p) => canBe(name, p, true))
        : null,
    vsnr:
      vsnr.length >= 10 && known.length
        ? known.some((k) => vsnr.includes(k) || k.includes(vsnr))
        : null,
  };
}
