/**
 * Which date of a letter is the date of the letter (handover v1.2 ch. 05).
 * Pure. Used for the queue, the matching and the full-screen review.
 *
 * A letter carries many dates: of birth, of an earlier letter, a deadline,
 * the one on an enclosed form. PREFERENCE below says which one counts and
 * in which order. When nothing fits, the date stays unknown and a person
 * enters it: a wrong date is worse than none. A date that may be one of
 * birth is never taken.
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

type Meaning = 'letter' | 'other' | null;

/**
 * Every word that says what a date means, on its line or as a heading.
 * Birth first: "Geb. Datum" and "birth date" are not "Datum" and "date".
 */
const LABEL = new RegExp(
  [
    '(?<birth>\\bgeb(?:urt(?!sname|sort)\\w*|(?:\\.|oren|\\b)(?:[ .-]{0,3}(?:datum|dat|am)\\b)?)' +
      '|\\bdate of birth\\b|\\bbirth ?(?:date|day)\\b|\\bborn\\b|\\bd\\.?o\\.?b\\b)',
    '(?<own>\\bdatum (?:des|dieses) (?:schreibens|briefe?s|bescheide?s)\\b)',
    // "Zahlungsdatum", "Ort, Datum", "Datum, Unterschrift", "Datum der …".
    '(?<foreign>\\bort\\W{1,3}datum\\b|[a-z-]datum\\b' +
      '|\\bdatum(?: (?:der|des|vom|und)\\b|\\W{1,3}unterschrift))',
    '(?<plain>\\bdatum\\b|\\bdate\\b(?! of))',
    // As a heading or before a colon: "Ihr Schreiben vom".
    '(?<from>\\b(?:vom|bis)(?=\\s*(?:[|:\\n]|$|[a-z]*datum)))',
  ].join('|'),
  'g'
);

/** Words right before a date that is not the one of this letter. */
const OTHER_DATE = new RegExp(
  '(?:' +
    [
      '\\bverstorben',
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
/** "Lübeck, den": says for itself what the date is. */
const PLACE_DEN = /(?:^|\n)[^\n]*[a-z)],\s?den\s$/;

/**
 * What the labels say about each date. A label on the line of the date
 * counts for it. Several headings before several dates (a table) go by
 * their position; when the numbers differ nobody can tell, and none of
 * these dates is the one of the letter.
 */
function meaningsOf(dates: FoundDate[]): Meaning[] {
  const out: Meaning[] = dates.map(() => null);
  for (let i = 0; i < dates.length; i++) {
    const { before } = dates[i];
    const labels = [...before.matchAll(LABEL)];
    if (!labels.length || PLACE_DEN.test(before)) continue;
    const meaning = (m: RegExpMatchArray): Meaning =>
      m.groups!.own || m.groups!.plain ? 'letter' : 'other';
    const end = (m: RegExpMatchArray) => m.index! + m[0].length;
    const last = labels[labels.length - 1];
    const previous = labels[labels.length - 2];
    const heading =
      before.slice(end(last)).includes('\n') ||
      (!!previous &&
        /^[^\w\n]*$/.test(before.slice(end(previous), last.index)));
    if (!heading || labels.length === 1) {
      out[i] = meaning(last);
      continue;
    }
    // The values: this date and those after it in the same row or list.
    let to = i + 1;
    while (
      to < dates.length &&
      !dates[to].before.match(LABEL) &&
      (!dates[to].before.includes('\n') || /^\W*$/.test(dates[to].before))
    )
      to++;
    for (let n = i; n < to; n++)
      out[n] = to - i === labels.length ? meaning(labels[n - i]) : 'other';
    i = to - 1;
  }
  return out;
}

/** The people a letter names, in parts: a date beside one is their birth. */
function namesIn(folded: string): Set<string> {
  const names = new Set<string>();
  for (const m of folded.matchAll(
    /\b(?:herrn?|frau|name|versicherte[rn]?)\b[\s:]*([a-z' -]+(?:\n(?=[a-z' -]+(?:\n|$))[a-z' -]+)?)/g
  ))
    for (const word of m[1].split(/[^a-z'-]+/))
      if (word.length > 1) names.add(word);
  return names;
}

interface Place {
  /** What stands before the date on its own line. */
  line: string;
  /** The line above. */
  above: string;
  /** Another date stands before it on the line. */
  second: boolean;
}

/**
 * How a letter says its date, the surest way first. The first way that fits
 * any date wins, whatever stands higher on the page. This is the only place
 * with the order.
 */
const PREFERENCE: {
  way: string;
  fits: (d: Place & { meaning: Meaning; person: boolean }) => boolean;
  /** Also below the salutation, where other dates are usual. */
  inBody: boolean;
}[] = [
  {
    way: '"Datum: 04.01.2027", also as a heading',
    fits: (d) => d.meaning === 'letter',
    inBody: true,
  },
  {
    way: '"Berlin, den 04.01.2027"',
    fits: (d) => /[a-z)],\s?den\s$/.test(d.line),
    inBody: true,
  },
  {
    way: '"Berlin, 04.01.2027", not "Muster, Mei, 12.05.1991"',
    fits: (d) => !d.second && !d.person && /^[^,:|]*[a-z)],\s$/.test(d.line),
    inBody: false,
  },
  {
    way: 'a date alone on its line in the head of the letter',
    fits: (d) => !d.second && !d.person && !/\w/.test(d.line),
    inBody: false,
  },
];

/** Where the head of a letter without a salutation ends at the latest. */
const HEAD_LENGTH = 2000;
const CLOSING = /mit freundlichen? gr(?:ue|u)(?:ss|s)/;
/** An older date may be one of birth, whatever stands beside it. */
const OLDEST_YEARS = 15;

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
export function pickLetterDate(text: string, now = new Date()): string | null {
  if (isForm(text)) return null;
  const folded = text.split(/\r?\n/).map(foldText).join('\n');
  // What follows the closing is an enclosure.
  const closing = folded.search(CLOSING);
  const letter = closing === -1 ? folded : folded.slice(0, closing);
  const salutation = letter.search(SALUTATION);
  const head = letter.slice(0, salutation === -1 ? HEAD_LENGTH : salutation);
  const body = salutation === -1 ? '' : letter.slice(salutation);

  const names = namesIn(folded);
  const births = birthDaysIn(text);
  const oldest = `${now.getFullYear() - OLDEST_YEARS}${now.toISOString().slice(4, 10)}`;
  const maybeBirth = (iso: string) =>
    iso < oldest ||
    (iso < '2015' &&
      births.has(iso.slice(8) + iso.slice(5, 7) + iso.slice(2, 4)));
  const pick = (part: string, ways: typeof PREFERENCE): string | null => {
    const all = datesIn(part);
    const meanings = meaningsOf(all);
    const dates = all.flatMap((d, i) => {
      if (
        !d.iso ||
        maybeBirth(d.iso) ||
        meanings[i] === 'other' ||
        (!meanings[i] &&
          (OTHER_DATE.test(d.before) || DEADLINE_LINE.test(d.before)))
      )
        return [];
      const lines = d.before.split('\n');
      const line = lines[lines.length - 1];
      const above = lines.slice(0, -1).filter((l) => l.trim());
      const place: Place = {
        line,
        above: above[above.length - 1] ?? '',
        second: i > 0 && lines.length === 1,
      };
      const person = `${place.line}\n${place.above}`
        .split(/[^a-z'-]+/)
        .some((w) => names.has(w) || /^(?:herrn?|frau|betr)$/.test(w));
      return [{ iso: d.iso, ...place, meaning: meanings[i], person }];
    });
    for (const { fits } of ways) {
      const found = dates.find(fits);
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
