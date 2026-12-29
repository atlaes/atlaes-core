/**
 * Return channel, pure part: read a DRV letter's OCR text and decide where
 * it belongs. No I/O; the service supplies the text and the firm's cases.
 *
 *  - extractLetterFields: VSNR(s), the firm's Aktenzeichen (12345-YY), the
 *    addressee name and the letter date.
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
import {
  compact,
  containsName,
  normalizeText,
} from '../statement-import/match';

// 2-digit area + 6-digit birth date + birth-name initial + 2-digit serial
// + check digit; usually printed "65 170839 J 003" or run together.
const VSNR_PATTERN =
  /\b(\d{2})\s{0,2}(\d{6})\s{0,2}([A-Z])\s{0,2}(\d{2})\s?(\d)\b/g;
const AZ_PATTERN = /\b(\d{5}-\d{2})\b/g;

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

const REJECTION =
  /\babgelehnt\b|\bablehnung\b|\blehnen wir\b.{0,60}\bab\b|nicht (ent)?sprochen werden|kein(en)? anspruch auf (eine )?(beitrags)?erstattung|nicht erstattet werden|erstattung (ist|kommt) nicht (moeglich|in betracht)/;
const REFUND_DECISION =
  /bescheid (ueber|zur|zu ihrem antrag auf) (die )?(beitrags)?erstattung|erstattungsbescheid|beitragserstattung\s*-?\s*bescheid|erstatten wir ihnen|erstattungsbetrag/;
const DOCUMENT_REQUEST =
  /bitte (senden|reichen|schicken|uebersenden|legen) sie|benoetigen wir|fehlende unterlagen|unterlagen fehlen|\brueckfrage\b|\banforderung\b|reichen sie .{0,60}\bein\b|bitten wir (sie )?um (die )?(uebersendung|zusendung|vorlage)/;

export function classifyLetter(text: string): LetterType {
  const t = foldText(text);
  if (REJECTION.test(t)) return 'rejection';
  if (REFUND_DECISION.test(t)) return 'refund_decision';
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
}

export interface LetterMatch {
  claimId: string | null;
  method: LetterMatchMethod | null;
  reason: LetterMatchReason;
  /** Cases ATLAES should look at first (queue only). */
  candidates: string[];
}

const caseVsnr = (c: LetterCandidate) =>
  [c.vsnr, c.svNummer]
    .map((v) => (v ? compact(v) : ''))
    .filter((v) => v.length >= 10);

const TITLES = new Set(['DR', 'PROF', 'DIPL', 'ING', 'HERR', 'HERRN', 'FRAU']);

/** The file number the DRV quotes back to the firm ("Ihr Zeichen: …"). */
const LABELLED_AZ =
  /(?:ihre?s?\s+zeichen|ihr\s+az|ihre\s+nachricht)[^\d\n]{0,30}\n?[^\d\n]{0,10}(\d{5}-\d{2})\b/gi;

/**
 * The person the letter names is someone else: another surname, or the same
 * surname with a different first name (a spouse, a sibling).
 */
function namesSomeoneElse(
  letterName: string | null,
  c: LetterCandidate
): boolean {
  if (!letterName || (!c.lastName && !c.birthName)) return false;
  const norm = normalizeText(letterName);
  const surname = [c.lastName, c.birthName].find((n) => containsName(norm, n));
  if (!surname) return true;
  const surnameParts = normalizeText(surname).trim().split(' ');
  const rest = norm
    .trim()
    .split(' ')
    .filter((p) => p.length > 1 && !TITLES.has(p) && !surnameParts.includes(p));
  const first = normalizeText(c.firstName ?? '')
    .trim()
    .split(' ')
    .filter(Boolean);
  return (
    !!rest.length && !!first.length && !first.some((p) => rest.includes(p))
  );
}

/**
 * Files a letter only when one case is confirmed by two of Aktenzeichen,
 * VSNR and name (current or birth surname count once) and nothing in the
 * letter contradicts it. Everything else waits for ATLAES with the case as
 * a suggestion (handover v1.2, ch. 05 "Match the case").
 */
export function matchLetter(
  text: string,
  fields: LetterExtraction,
  candidates: LetterCandidate[]
): LetterMatch {
  const norm = normalizeText(text);
  const compactText = compact(text);
  const labelledAz = [...text.matchAll(LABELLED_AZ)].map((m) => m[1]);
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
    const az = !!ref && fields.az.includes(ref);
    const vsnr = known.some((v) => compactText.includes(v));
    const otherName = namesSomeoneElse(fields.name, c);
    const name =
      !otherName &&
      (containsName(norm, c.lastName) || containsName(norm, c.birthName));
    return {
      c,
      az,
      vsnr,
      name,
      otherName,
      conflict:
        otherName ||
        (!vsnr && known.length > 0 && fields.vsnr.length > 0) ||
        (!az && !!ref && labelledAz.length > 0),
      score: Number(az) + Number(vsnr) + Number(name),
    };
  });
  const strong = evidence.filter((e) => e.az || e.vsnr);
  const cases = (es: typeof evidence) => es.map((e) => e.c);

  if (
    strong.some((e) => e.az) &&
    strong.some((e) => e.vsnr) &&
    !strong.some((e) => e.az && e.vsnr)
  ) {
    return queue('conflict', cases(strong));
  }

  let eligible = strong.filter((e) => e.score >= 2 && !e.conflict);
  // Two cases of the same person: the file number tells them apart.
  if (eligible.length > 1 && eligible.filter((e) => e.az).length === 1)
    eligible = eligible.filter((e) => e.az);
  if (eligible.length === 1) {
    const [e] = eligible;
    const method = !e.az ? 'vsnr_name' : e.vsnr ? 'az_vsnr' : 'az_name';
    return { claimId: e.c.claimId, method, reason: method, candidates: [] };
  }
  if (eligible.length > 1) return queue('ambiguous', cases(eligible));
  if (strong.length > 1) return queue('ambiguous', cases(strong));
  if (strong.length === 1) {
    const [e] = strong;
    return queue(
      e.otherName
        ? 'name_conflict'
        : e.conflict
          ? 'conflict'
          : e.az
            ? 'az_only'
            : 'vsnr_without_name',
      cases(strong)
    );
  }

  const byName = evidence.filter(
    (e) => e.name && containsName(norm, e.c.firstName)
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
  conflict: 'Aktenzeichen and VSNR contradict each other or the case',
  none: 'No VSNR, Aktenzeichen or client name found',
  ocr_failed: 'The file could not be read',
};
