/**
 * Which date of a letter is the date of the letter (handover v1.2 ch. 05).
 * Pure. Used for the queue, the matching and the full-screen review.
 *
 * A letter carries many dates: of birth, of an earlier letter, a deadline,
 * the one on an enclosed form. PREFERENCE below says which one counts and
 * in which order. When nothing fits, the date stays unknown and a person
 * enters it: a wrong date is worse than none.
 *
 * A form has no date of a letter ("No inferred DRV issue date").
 */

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

interface FoundDate {
  /** Null: no date this rule can use, for example before 1990. */
  iso: string | null;
  /** The text between the date before it and this one. */
  before: string;
}

function datesIn(folded: string): FoundDate[] {
  let end = 0;
  return [...folded.matchAll(DATE_IN_TEXT)].map((m) => {
    const month = m[2] ? Number(m[2]) : (MONTHS[m[4]] ?? 0);
    const before = folded.slice(end, m.index);
    end = m.index! + m[0].length;
    return { iso: isoDate(Number(m[1]), month, Number(m[3] ?? m[5])), before };
  });
}

/** The first date of a phrase, whatever it means. */
export const firstDateIn = (text: string): string | null =>
  datesIn(foldText(text)).find((d) => d.iso)?.iso ?? null;

// ------------------------------------------------------------------ forms

const FORM_NUMBER = /\b[VRSAG]\s?\d{4}\b/;
const FORM_TITLE =
  /\bantrag auf\b|\bvordruck\b|\bfragebogen\b|\berklaerung (?:zum|zur|des)\b|\bzutreffendes bitte ankreuzen\b/;
export const SALUTATION = /sehr geehrte|guten tag/;

/** A form, blank or filled in, without a letter in front of it. */
export function isForm(text: string): boolean {
  const t = foldText(text);
  return FORM_NUMBER.test(text) && FORM_TITLE.test(t) && !SALUTATION.test(t);
}

// --------------------------------------------------------- meaning of a date

/** Words right before a date that is not the one of this letter. */
const OTHER_DATE = new RegExp(
  '(?:' +
    [
      // Born, died, and any "…datum" that is not the plain "Datum".
      '\\bgeb(?:oren)?',
      '\\bgeburtstag',
      '\\bverstorben',
      '[a-z-]datum',
      // "Ihr Schreiben vom", "am", "Stand", "gültig ab", "Eingang".
      '\\b(?:vom|von|am|ab|seit|stand|version|eingang|eingegangen|erhalten)',
      // Deadlines.
      '\\b(?:bis|zum|spaetestens|frist|termin|fuer den)',
      '\\b(?:mon|diens|donners|frei|sams|sonn)tag,? den',
      '\\bmittwoch,? den',
    ].join('|') +
    ')\\W{0,4}$'
);
/** "Antwort bis Freitag, 15.01.": a deadline further left on the line. */
const DEADLINE_LINE =
  /\b(?:bis|spaetestens|frist|termin|antwort|rueckantwort)\b[^\n]*$/;
/** "Frau Mei Beispiel, 12.05.1991": a person with the date of birth. */
const PERSON_LINE =
  /(?:^|\n)\W*(?:herrn?|frau|betr|versicherte[rn]?|name|geb(?:oren|urtsname)?)\b[^\n]*$/;

const meansSomethingElse = (before: string) =>
  OTHER_DATE.test(before) || DEADLINE_LINE.test(before);

/**
 * How a letter says its date, the surest way first. The first way that fits
 * any date wins, whatever stands higher on the page. This is the only place
 * with the order.
 */
const PREFERENCE: {
  way: string;
  fits: (before: string) => boolean;
  /** Also below the salutation, where other dates are usual. */
  inBody: boolean;
}[] = [
  {
    way: '"Datum: 04.01.2027", not "Geburtsdatum" or "Ort, Datum"',
    fits: (b) =>
      /(?<![a-z-])(?<!\bort\W{1,3})datum\W{0,20}$/.test(b) ||
      /\bdatum (?:des|dieses) (?:schreibens|briefe?s|bescheide?s)\W{0,20}$/.test(
        b
      ),
    inBody: true,
  },
  {
    way: '"Berlin, den 04.01.2027"',
    fits: (b) => /[a-z)],\s?den\s$/.test(b) && !meansSomethingElse(b),
    inBody: true,
  },
  {
    way: '"Berlin, 04.01.2027"',
    fits: (b) =>
      /[a-z)],\s$/.test(b) && !meansSomethingElse(b) && !PERSON_LINE.test(b),
    inBody: false,
  },
  {
    way: 'a date in the head of the letter that is nothing else',
    fits: (b) => !meansSomethingElse(b) && !PERSON_LINE.test(b),
    inBody: false,
  },
];

/** Where the head of a letter without a salutation ends at the latest. */
const HEAD_LENGTH = 2000;
const CLOSING = /mit freundlichen? gr(?:ue|u)(?:ss|s)/;

/** DDMMYY of every insurance number (VSNR) in the text. */
const birthDaysIn = (text: string) =>
  new Set(
    [
      ...text
        .toUpperCase()
        .matchAll(/\b\d{2}\s{0,2}(\d{6})\s{0,2}[A-Z]\s{0,2}\d{2}\s?\d\b/g),
    ].map((m) => m[1])
  );

/** The date of the letter as read, or null: a person enters it. */
export function pickLetterDate(text: string): string | null {
  if (isForm(text)) return null;
  const folded = text.split(/\r?\n/).map(foldText).join('\n');
  // What follows the closing is an enclosure.
  const closing = folded.search(CLOSING);
  const letter = closing === -1 ? folded : folded.slice(0, closing);
  const salutation = letter.search(SALUTATION);
  const head = letter.slice(0, salutation === -1 ? HEAD_LENGTH : salutation);
  const body = salutation === -1 ? '' : letter.slice(salutation);

  const births = birthDaysIn(text);
  const isBirth = (iso: string) =>
    iso < '2015' &&
    births.has(iso.slice(8) + iso.slice(5, 7) + iso.slice(2, 4));
  const pick = (part: string, ways: typeof PREFERENCE): string | null => {
    const dates = datesIn(part).filter((d) => d.iso && !isBirth(d.iso));
    for (const { fits } of ways) {
      const found = dates.find((d) => fits(d.before));
      if (found) return found.iso;
    }
    return null;
  };
  return (
    pick(head, PREFERENCE) ??
    pick(
      body,
      PREFERENCE.filter((p) => p.inBody)
    )
  );
}
