/**
 * What a DRV letter says, read from its text by rules (handover v1.2 ch. 05
 * "Classification"): kind, response deadline, office, form numbers, dates
 * and requested items, each with its page and sentence. Pure, no I/O.
 *
 * Every value is a suggestion for a person. What the text does not support
 * stays unknown: a period such as "innerhalb eines Monats" gives no date,
 * and a form number alone is no request, submission or receipt.
 */

import { DRV_OFFICES } from '../drv-refund-decision-extraction';
import {
  classifyLetter,
  extractLetterDate,
  foldText,
  hasRejectionWording,
} from '../law-firm-letters/extract';
import type { LetterType } from '../../drizzle/schema/law-firm-letters';

export const LETTER_KINDS = [
  'refund_decision',
  'rejection',
  'document_request',
  'reminder',
  'transfer_notice', // Abgabemitteilung
  'insurance_record', // Versicherungsverlauf
  'clarification_decision', // Feststellungsbescheid
  'waiting_period_info', // Wartezeitauskunft
  'refund_information', // A1830 and similar
  'no_insurance_found',
  'other',
] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];

/** The kinds in the four types the next steps know. */
export const TYPE_OF_KIND: Record<LetterKind, LetterType> = {
  refund_decision: 'refund_decision',
  rejection: 'rejection',
  document_request: 'document_request',
  reminder: 'document_request',
  transfer_notice: 'other',
  insurance_record: 'other',
  clarification_decision: 'other',
  waiting_period_info: 'other',
  refund_information: 'other',
  no_insurance_found: 'other',
  other: 'other',
};

export const LETTER_STATES = [
  'incoming_request',
  'notice',
  'completed_response',
  'blank_form',
  'unclear',
] as const;
export type LetterState = (typeof LETTER_STATES)[number];

export const REQUEST_PERSONS = [
  'client',
  'spouse',
  'late_spouse',
  'child',
  'unknown',
] as const;
export type RequestPerson = (typeof REQUEST_PERSONS)[number];

/** Where in the letter it stands. */
export interface Evidence {
  page: number;
  sentence: string;
}

export interface ReadDeadline extends Evidence {
  /** An objection period is never the deadline of a request. */
  for: 'response' | 'objection';
  date: string | null;
  /** "innerhalb eines Monats": when it starts, only a person can tell. */
  period: string | null;
}

export interface ReadRequest extends Evidence {
  item: string;
  person: RequestPerson;
  /** False: "falls vorhanden" and the like. */
  mandatory: boolean;
  /** "original", "certified copy", "signed", as the sentence says. */
  needs: string[];
}

export interface LetterReading {
  kind: LetterKind;
  kindEvidence: Evidence | null;
  state: LetterState;
  /** The earliest date to answer by; null: none is in the letter. */
  deadline: string | null;
  deadlines: ReadDeadline[];
  office: string | null;
  officeEvidence: Evidence | null;
  /** Transfer notice: who has the case now. */
  receivingOffice: string | null;
  /** Date of the letter. */
  issueDate: string | null;
  /** "V0900", with the month of the form version where it is printed. */
  forms: { number: string; version: string | null; page: number }[];
  requests: ReadRequest[];
  /** Pages where something stands that could not be read. */
  unreadablePages: number[];
}

/** Images and table lines of the OCR are no text. */
export const plainText = (page: string) =>
  page
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\|/g, ' ')
    .trim();

/** At least one word or number: anything less was not read. */
export const isReadable = (page: string) =>
  /[\p{L}\d]{2}/u.test(plainText(page));

/**
 * No text was found on the page, or only its number: probably the empty back
 * of a scan, but it can also be too faint to read. So the person who closes
 * the letter confirms it (./original-check.ts). A page where the reading
 * found a picture and no text is unreadable, not blank.
 */
export const isBlank = (page: string) => /^[\s\-–—.]*\d?[\s\-–—.]*$/.test(page);

/**
 * Sentences and list lines of a page. A line break inside a sentence does
 * not end it; a dot after a number or a short abbreviation does not either.
 */
export function sentencesOf(page: string): string[] {
  return plainText(page)
    .replace(/\r/g, '')
    .replace(/\*\*|__/g, '')
    .split(
      /\n\s*\n|\n(?=\s*(?:[-•*–#]|\d{1,2}[.)](?!\s*(?:Jan|Jän|Feb|März|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez))|[a-z]\))\s)/
    )
    .flatMap((block) =>
      block
        .replace(/\s+/g, ' ')
        .split(/(?<=(?:[a-zäöüß)]{3}|\d{4})[.!?])\s+(?=["„(]?[A-ZÄÖÜ0-9])/)
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

const MONTHS =
  'januar|jaenner|februar|maerz|april|mai|juni|juli|august|september|oktober|november|dezember';
const DATE = `\\d{1,2}\\.\\s?(?:\\d{1,2}\\.\\s?\\d{4}|(?:${MONTHS})\\s+\\d{4})`;

const isoOf = (text: string): string | null => extractLetterDate(text);

const REQUEST_WORDS =
  /\bbitte (?:senden|reichen|schicken|uebersenden|legen|fuegen|teilen|fuellen|beantworten)\b|\bbenoetigen wir\b|\bwir benoetigen\b|\bfehlende unterlagen\b|\bunterlagen fehlen\b|\bbitten wir\b|\bwir bitten\b|\breichen sie\b|\bsenden sie\b|\bnoch folgende\b|\bfolgende (?:unterlagen|nachweise|angaben)\b/;
const NOT_NEEDED =
  /\bnicht (?:mehr )?(?:erforderlich|benoetigt|notwendig|noetig|einreichen|einzureichen|zu uebersenden)\b|\bbenoetigen wir (?:\w+ ){0,3}nicht\b/;
const OPTIONAL =
  /\bfalls\b|\bsofern\b|\bsoweit\b|\bgegebenenfalls\b|\bggf\b|\bwenn (?:moeglich|vorhanden)\b|\bfreiwillig\b|\bkoennen sie\b/;
const ANSWER_WORDS =
  /\bbitte\b|\bbitten\b|antwort|\bsenden\b|\buebersend|\beinreich|\breichen\b|\beingang\b|\beingegangen\b|\bvorleg|\bvorzulegen\b|\bfrist\b|\btermin\b|\bmitteil|\bteilen\b|\bbenoetig|\bspaetestens\b/;
const OBJECTION = /\bwiderspruch|\brechtsbehelf|\bklage\b/;
const PERIOD =
  /\b(?:innerhalb|binnen)\s+(?:von\s+)?(?:einer?s?|einem|zwei|drei|vier|sechs|acht|zehn|\d{1,3})\s+(?:tagen?|wochen?|monate?n?s?)\b/;

/** "vom 01.01.2010 bis 31.12.2015" is a period of time, not a deadline. */
const UNTIL = new RegExp(
  `(?<!(?:vom|von|ab|seit)\\s(?:dem\\s)?${DATE}\\s)(?:\\bbis\\s(?:spaetestens\\s)?(?:zum\\s|am\\s)?|\\bspaetestens\\s(?:bis\\s)?(?:zum\\s|am\\s)?|\\b(?:frist|termin|rueckantwort|antwort)\\b[^.\\d]{0,30})(${DATE})`,
  'g'
);

function deadlinesOf(
  sentence: string,
  page: number,
  issued: string | null
): ReadDeadline[] {
  const t = foldText(sentence);
  const at = { page, sentence };
  const forWhat = OBJECTION.test(t) ? 'objection' : 'response';
  if (forWhat === 'response' && !ANSWER_WORDS.test(t)) return [];
  const dates = [...t.matchAll(UNTIL)]
    .map((m) => isoOf(m[1]))
    // A day before the letter was written is about something else.
    .filter((d): d is string => !!d && (!issued || d >= issued));
  if (dates.length)
    return [...new Set(dates)].map((date) => ({
      ...at,
      for: forWhat,
      date,
      period: null,
    }));
  const period = PERIOD.exec(t)?.[0];
  return period ? [{ ...at, for: forWhat, date: null, period }] : [];
}

const ITEMS: [RegExp, string][] = [
  [/reisepass|\bpass(?:kopie|es)?\b|personalausweis/, 'Passport or ID card'],
  [/geburtsurkunde/, 'Birth certificate'],
  [/heiratsurkunde|eheurkunde/, 'Marriage certificate'],
  [/sterbeurkunde/, 'Death certificate'],
  [/scheidungsurteil/, 'Divorce decree'],
  [/abmeldebescheinigung|abmeldebestaetigung/, 'Deregistration certificate'],
  [
    /\bmeldebescheinigung|aufenthaltsbescheinigung|wohnsitz\w*nachweis|nachweis\w* .{0,40}\bwohnsitz/,
    'Proof of residence',
  ],
  [
    /bankverbindung|kontoverbindung|\biban\b|zahlungserklaerung/,
    'Bank details',
  ],
  [/vollmacht/, 'Power of attorney'],
  [
    /(?:sozial)?versicherungsausweis|versicherungsnummernachweis/,
    'Social insurance card',
  ],
  [
    /arbeitsbescheinigung|gehaltsabrechnung|lohnabrechnung|lohnsteuerbescheinigung|meldung\w* zur sozialversicherung|beschaeftigungsnachweis/,
    'Proof of employment',
  ],
  [/staatsangehoerigkeit/, 'Proof of nationality'],
  [/uebersetzung/, 'Translation'],
  [/unterschrift|unterschrieben|unterzeichn/, 'Signature'],
];
const FORM = /\b([VRSAG])\s?(\d{4})\b/g;

const personOf = (t: string): RequestPerson =>
  /verstorben|hinterblieben|sterbeurkunde/.test(t)
    ? 'late_spouse'
    : /\behe(?:frau|mann|gatt|partner)|lebenspartner/.test(t)
      ? 'spouse'
      : /\bkind(?:er|es)?\b|\btochter\b|\bsohn(?:es)?\b/.test(t)
        ? 'child'
        : /\bihre?[rsnm]?\b|\bsie\b/.test(t)
          ? 'client'
          : 'unknown';

const needsOf = (t: string): string[] => [
  ...(/\bim original\b|\boriginal(?:e|s|dokument\w*|unterlagen)?\b|urschrift/.test(
    t
  )
    ? ['original']
    : []),
  ...(/beglaubigt/.test(t) ? ['certified copy'] : []),
  ...(/unterschr|unterzeichn/.test(t) ? ['signed'] : []),
];

function itemsIn(t: string): string[] {
  const items = ITEMS.filter(([re]) => re.test(t)).map(([, name]) => name);
  const forms = [...t.toUpperCase().matchAll(FORM)].map(
    (m) => `Form ${m[1]}${m[2]}`
  );
  const all = [...items, ...forms];
  // "der Vordruck ist zu unterschreiben" says how, not what.
  return all.length > 1 ? all.filter((i) => i !== 'Signature') : all;
}

const LIST_LINE = /^(?:[-•*–]|\d{1,2}[.)]|[a-z]\))\s/;

function requestsOf(sentences: string[], page: number): ReadRequest[] {
  const out: ReadRequest[] = [];
  // The list below "Bitte senden Sie uns folgende Unterlagen:".
  let list: { person: RequestPerson; mandatory: boolean } | null = null;
  for (const sentence of sentences) {
    const t = foldText(sentence);
    const asks = REQUEST_WORDS.test(t);
    const inList: boolean = !!list && LIST_LINE.test(sentence);
    if (!asks && !inList) {
      list = null;
      continue;
    }
    if (NOT_NEEDED.test(t)) continue;
    const own = personOf(t);
    const person: RequestPerson =
      inList && own === 'unknown' ? list!.person : own;
    const mandatory: boolean =
      !OPTIONAL.test(t) && (!inList || list!.mandatory);
    const items = itemsIn(t);
    if (asks && !inList && /:\s*$/.test(sentence)) {
      list = { person, mandatory };
      if (!items.length) continue;
    }
    for (const item of items.length ? items : ['Not recognised: read it'])
      out.push({ item, person, mandatory, needs: needsOf(t), page, sentence });
  }
  return out;
}

/** After the four types the queue knows; the first that fits counts. */
const KIND_RULES: [LetterKind, RegExp][] = [
  [
    'transfer_notice',
    /abgabemitteilung|abgabenachricht|\b(?:abgegeben|weitergeleitet|zustaendigkeitshalber)\b.{0,160}rentenversicherung|rentenversicherung.{0,160}\b(?:abgegeben|weitergeleitet)\b/,
  ],
  [
    'reminder',
    /\berinnerung\b|\berinnern wir\b|\bwir erinnern\b|\bbisher (?:noch )?(?:keine antwort|nicht (?:erhalten|eingegangen|geantwortet))\b|\bnoch keine antwort\b/,
  ],
  [
    'clarification_decision',
    /feststellungsbescheid|bescheid ueber die (?:klaerung|feststellung)|bescheid .{0,60}klaerung des versicherungskontos/,
  ],
  [
    'no_insurance_found',
    /\bkeine? (?:\w+ ){0,2}(?:versicherungszeiten|beitragszeiten|versicherungskonto|versicherungsnummer|rentenversicherungsbeitraege)\b.{0,80}\b(?:gespeichert|vorhanden|festgestellt|ermittelt|gefunden|vergeben|feststellen|ermitteln|finden)\b/,
  ],
  ['waiting_period_info', /wartezeitauskunft|auskunft .{0,40}\bwartezeit/],
  ['document_request', /(?!)/], // decided by classifyLetter
  ['insurance_record', /versicherungsverlauf/],
  [
    'refund_information',
    /\ba ?1830\b|\b(?:informationen?|merkblatt|hinweise) (?:\w+ ){0,4}(?:beitrags)?erstattung/,
  ],
];

function kindOf(
  text: string,
  pages: { page: number; sentences: string[] }[]
): { kind: LetterKind; evidence: Evidence | null } {
  const find = (test: (s: string) => boolean): Evidence | null => {
    for (const { page, sentences } of pages)
      for (const sentence of sentences)
        if (test(sentence)) return { page, sentence };
    return null;
  };
  const type = classifyLetter(text);
  if (type === 'rejection')
    return { kind: 'rejection', evidence: find(hasRejectionWording) };
  if (type === 'refund_decision')
    return {
      kind: type,
      evidence: find((s) => classifyLetter(s) === 'refund_decision'),
    };
  // Grants and refuses at once: staff have to read it.
  if (hasRejectionWording(text))
    return { kind: 'other', evidence: find(hasRejectionWording) };
  for (const [kind, re] of KIND_RULES) {
    if (kind === 'document_request') {
      if (type === 'document_request')
        return {
          kind,
          evidence: find((s) => classifyLetter(s) === 'document_request'),
        };
      continue;
    }
    const evidence = find((s) => re.test(foldText(s)));
    if (evidence) return { kind, evidence };
  }
  return { kind: 'other', evidence: null };
}

const SALUTATION = /sehr geehrte|guten tag/;
const FORM_TITLE =
  /\bantrag auf\b|\bvordruck\b|\bfragebogen\b|\berklaerung (?:zum|zur|des)\b|\bzutreffendes bitte ankreuzen\b/;

function stateOf(
  text: string,
  kind: LetterKind,
  forms: unknown[],
  requests: unknown[]
): LetterState {
  const t = foldText(text);
  if (forms.length && FORM_TITLE.test(t) && !SALUTATION.test(t)) {
    // Filled in, as far as text can show it: a number or a date of birth.
    const filled =
      /\b\d{2}\s?\d{6}\s?[A-Z]\s?\d{3}\b/.test(text) ||
      new RegExp(`geb\\w*\\W{0,6}${DATE}`).test(t);
    return filled ? 'completed_response' : 'blank_form';
  }
  if (kind === 'document_request' || kind === 'reminder' || requests.length)
    return 'incoming_request';
  return kind !== 'other' || SALUTATION.test(t) ? 'notice' : 'unclear';
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longest first: "Rheinland-Pfalz" is not "Rheinland". */
const OFFICE = new RegExp(
  `Deutsche[nr]?\\s+Rentenversicherung\\s+(${DRV_OFFICES.map((o) =>
    escape(o.replace('Deutsche Rentenversicherung ', ''))
  )
    .sort((a, b) => b.length - a.length)
    .map((o) => o.replace(/-/g, '\\s?-\\s?').replace(/ /g, '\\s+'))
    .join('|')})(?![\\wäöüß]|-[A-ZÄÖÜ])`,
  'i'
);

function officeIn(text: string): string | null {
  const found = OFFICE.exec(text.replace(/[*#|]/g, ' '))?.[1];
  if (!found) return null;
  const key = (s: string) => s.toLowerCase().replace(/[\s-]+/g, '');
  return (
    DRV_OFFICES.find((o) =>
      key(o).endsWith(`rentenversicherung${key(found)}`)
    ) ?? null
  );
}

const TRANSFER_WORDS = /abgegeben|abgabe|weitergeleitet|zustaendig/;

/** `pages`: the text of each page in order, empty where nothing was read. */
export function readLetterFacts(pages: string[]): LetterReading {
  const read = pages.map((text, i) => ({
    page: i + 1,
    text: plainText(text),
    sentences: sentencesOf(text),
  }));
  const text = read
    .map((p) => p.text)
    .filter(Boolean)
    .join('\n\n');
  const issueDate = extractLetterDate(
    read.find((p) => isReadable(p.text))?.text ?? ''
  );

  const { kind, evidence: kindEvidence } = kindOf(text, read);
  const deadlines = read.flatMap((p) =>
    p.sentences.flatMap((s) => deadlinesOf(s, p.page, issueDate))
  );
  const answerBy = deadlines
    .flatMap((d) => (d.for === 'response' && d.date ? [d.date] : []))
    .sort();

  const versions = new Map<
    string,
    { number: string; version: string | null; page: number }
  >();
  for (const p of read)
    for (const m of p.text.matchAll(
      /\b([VRSAG])\s?(\d{4})(?:\s?(?:-\s?\d{2}\s?)?(?:DRV|PDF|SB)?[^\n]{0,20}?(?:Stand|Version|AF)?\s?(\d{2}[./]\d{4}))?\b/g
    )) {
      const number = `${m[1]}${m[2]}`;
      if (!versions.has(number))
        versions.set(number, {
          number,
          version: m[3]?.replace('.', '/') ?? null,
          page: p.page,
        });
    }
  const forms = [...versions.values()];

  const requests = read.flatMap((p) => requestsOf(p.sentences, p.page));
  const state = stateOf(text, kind, forms, requests);

  // The sender: named outside a sentence about giving the case away.
  let office: string | null = null;
  let officeEvidence: Evidence | null = null;
  let receivingOffice: string | null = null;
  for (const p of read)
    for (const s of p.sentences) {
      const named = officeIn(s);
      if (!named) continue;
      if (kind === 'transfer_notice' && TRANSFER_WORDS.test(foldText(s))) {
        if (named !== office) receivingOffice ??= named;
      } else if (!office) {
        office = named;
        officeEvidence = { page: p.page, sentence: s };
      }
    }

  return {
    kind,
    kindEvidence,
    state,
    deadline: answerBy[0] ?? null,
    deadlines,
    office,
    officeEvidence,
    receivingOffice,
    issueDate,
    forms,
    // The answer on a form is not a request.
    requests:
      state === 'completed_response' || state === 'blank_form' ? [] : requests,
    unreadablePages: pages.flatMap((text, i) =>
      isReadable(text) || isBlank(text) ? [] : [i + 1]
    ),
  };
}
