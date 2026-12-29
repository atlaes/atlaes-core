/**
 * Checks the AI's passport fields against what the OCR text really says.
 *
 * The extraction model sees only the OCR text. On a Thai passport it took
 * the country code of the machine-readable zone (MRZ) as part of the
 * surname ("P<THAINTANI<<…" → THAINTANI) and made up the issue and expiry
 * dates, which stood nowhere in the text (tester report, 28 Dec 2026).
 *
 *  - readMrz: the two MRZ lines of a passport (ICAO 9303, TD3), by position.
 *    Only accepted when all three check digits of line 2 are right.
 *  - verifyPassportFields: the MRZ decides surname, birth and expiry date
 *    and number; any other value must be found in the text, else it is left
 *    empty for the client to type.
 */

export interface PassportFields {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  gender: string;
  placeOfBirth: string;
  nationality: string;
  passportNumber: string;
  passportIssueDate: string;
  passportExpiryDate: string;
  issuingCountry: string;
  mrz1?: string;
  mrz2?: string;
}

export interface Mrz {
  /** Three letters, filler removed ("D<<" → "D"). */
  nationality: string;
  /** Null when longer than the nine characters line 2 has room for. */
  passportNumber: string | null;
  dateOfBirth: string;
  expiryDate: string;
  gender: '' | 'male' | 'female';
  /** Null when line 1 was not read, or not clearly enough. */
  surname: string | null;
  givenNames: string | null;
  line1: string | null;
  line2: string;
}

export interface FieldCheck {
  mrzFound: boolean;
  mrzNameFound: boolean;
  /** Characters outside the MRZ: near zero = the printed part was not read. */
  printedChars: number;
  /** Field names only, never values: they go to the logs. */
  corrected: string[];
  dropped: string[];
}

const WEIGHTS = [7, 3, 1];

export function mrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i += 1) {
    const ch = field[i];
    const value =
      ch === '<' ? 0 : /\d/.test(ch) ? Number(ch) : ch.charCodeAt(0) - 55;
    sum += value * WEIGHTS[i % 3];
  }
  return sum % 10;
}

const DIGIT_LOOKALIKES: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
};

/** Letters the OCR reads for digits, where only a digit can stand. */
const digits = (s: string) =>
  s.replace(/[OQDILZSB]/g, (ch) => DIGIT_LOOKALIKES[ch]);

const mrzLine = (line: string) =>
  line
    .replace(/&lt;/gi, '<')
    .replace(/[‹«]/g, '<')
    .replace(/[\s\\`*_|]/g, '')
    .toUpperCase();

function isoFromYymmdd(value: string, century: (yy: number) => number) {
  const yy = Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  const year = century(yy) + yy;
  const date = new Date(Date.UTC(year, month - 1, day));
  // Unknown parts are printed as "<<" or "00": no usable date.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

type Line2 = Omit<Mrz, 'surname' | 'givenNames' | 'line1'>;

/** Line 2 anywhere in `s`: the check digits decide where it starts. */
function parseLine2(s: string, now: Date): Line2 | null {
  for (let i = 0; i + 28 <= s.length; i += 1) {
    const c = s.slice(i, i + 28);
    const number = c.slice(0, 9);
    const nationality = c.slice(10, 13);
    if (!/^[A-Z0-9]/.test(number) || !/^[A-Z][A-Z<]{2}$/.test(nationality)) {
      continue;
    }
    if (!/^[A-Z0-9<]+$/.test(c)) continue;
    const birth = digits(c.slice(13, 19));
    const expiry = digits(c.slice(21, 27));
    const checks = [c[9], c[19], c[27]].map(digits);
    if (!/^\d{12}$/.test(birth + expiry)) continue;
    // "<" as the first check digit: the number continues further right.
    const longNumber = checks[0] === '<';
    if (!longNumber && checks[0] !== String(mrzCheckDigit(number))) continue;
    if (checks[1] !== String(mrzCheckDigit(birth))) continue;
    if (checks[2] !== String(mrzCheckDigit(expiry))) continue;
    const thisYear = now.getUTCFullYear() % 100;
    const dateOfBirth = isoFromYymmdd(birth, (yy) =>
      yy > thisYear ? 1900 : 2000
    );
    const expiryDate = isoFromYymmdd(expiry, () => 2000);
    if (!dateOfBirth || !expiryDate) continue;
    return {
      nationality: nationality.replace(/</g, ''),
      passportNumber: longNumber ? null : number.replace(/</g, ''),
      dateOfBirth,
      expiryDate,
      gender: c[20] === 'M' ? 'male' : c[20] === 'F' ? 'female' : '',
      line2: s.slice(i, i + 44),
    };
  }
  return null;
}

/**
 * Line 1 has no check digit and no separator after the country code, so it
 * is only read when the code equals the nationality of line 2.
 */
function parseLine1(s: string, nationality: string) {
  const code = nationality.padEnd(3, '<');
  // "P<THA", "PNTHA", or "PTHA" when the OCR dropped the filler.
  const start = [2, 1].find(
    (at) => s[0] === 'P' && s.slice(at, at + 3) === code
  );
  if (start === undefined) return null;
  const names = s.slice(start + 3, start + 42);
  const m = /^([A-Z]+(?:<[A-Z]+)*)<<([A-Z]+(?:<[A-Z]+)*)(?:<|$)/.exec(names);
  if (!m) return null;
  return {
    surname: m[1].replace(/</g, ' '),
    givenNames: m[2].replace(/</g, ' '),
    line1: s.slice(0, 44),
  };
}

export function readMrz(rawText: string, now: Date = new Date()): Mrz | null {
  const lines = rawText.split(/\r?\n/).map(mrzLine);
  for (let i = 0; i < lines.length; i += 1) {
    const second = lines[i].length >= 28 ? parseLine2(lines[i], now) : null;
    if (!second) continue;
    // Line 1 stands above, or before line 2 when the OCR joined them.
    for (const line of [lines[i], ...lines.slice(0, i).reverse()]) {
      const at = line.search(/P[A-Z<][A-Z<]{3}[A-Z<]*<</);
      const first =
        at === -1 ? null : parseLine1(line.slice(at), second.nationality);
      if (first) return { ...second, ...first };
    }
    return { ...second, surname: null, givenNames: null, line1: null };
  }
  return null;
}

/** The text without its MRZ lines: what is printed on the page. */
function printedText(rawText: string): string {
  return rawText
    .split(/\r?\n/)
    .filter((line) => !/<{2,}/.test(mrzLine(line)))
    .join('\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
}

/** Upper-case letters and digits, accents removed; keeps other scripts. */
const fold = (s: string) =>
  s
    .replace(/ß/g, 'SS')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const compact = (s: string) => fold(s).replace(/ /g, '');

/** MRZ spelling of a printed name: Ä → AE and so on (ICAO 9303). */
const transliterate = (s: string) =>
  s
    .replace(/[äÄæÆ]/g, 'AE')
    .replace(/[öÖøØœŒ]/g, 'OE')
    .replace(/[üÜ]/g, 'UE')
    .replace(/[åÅ]/g, 'AA')
    .replace(/[đĐ]/g, 'D')
    .replace(/[łŁ]/g, 'L');

const sameName = (printed: string, mrz: string) =>
  [compact(printed), compact(transliterate(printed))].includes(compact(mrz));

/** Every word of the value stands in the text as a word of its own. */
function wordsIn(value: string, folded: string): boolean {
  const words = fold(value).split(' ').filter(Boolean);
  return (
    words.length > 0 && words.every((w) => ` ${folded} `.includes(` ${w} `))
  );
}

/** At least one real word of the value stands in the text. */
function someWordIn(value: string, folded: string): boolean {
  return fold(value)
    .split(' ')
    .some((w) => w.length >= 3 && folded.includes(w));
}

/**
 * Day and year close together in the text, in either order, or the date
 * without separators. The month is not compared: it may be a word in any
 * language.
 */
function dateIn(iso: string, printed: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return compact(iso) !== '' && compact(printed).includes(compact(iso));
  const [, y, mo, d] = m;
  const day = `(?<!\\d)0?${Number(d)}(?!\\d)`;
  const year = `(?<!\\d)(?:${y}|${y.slice(2)})(?!\\d)`;
  const near = `[^\\n]{1,24}?`;
  return (
    new RegExp(`${day}${near}${year}`).test(printed) ||
    new RegExp(`${year}${near}${day}`).test(printed) ||
    new RegExp(`(?<!\\d)(?:${d}${mo}${y}|${y}${mo}${d})(?!\\d)`).test(printed)
  );
}

const TITLE = /^(?:MR|MRS|MS|MISS|MASTER)\.?\s+(?=\S)/i;

export function verifyPassportFields(
  data: PassportFields,
  rawText: string,
  now: Date = new Date()
): { data: PassportFields; check: FieldCheck } {
  const mrz = readMrz(rawText, now);
  const printed = printedText(rawText);
  const folded = fold(printed);
  const out = { ...data };
  const corrected: string[] = [];
  const dropped: string[] = [];

  const set = (field: keyof PassportFields, value: string) => {
    if (out[field] === value) return;
    corrected.push(field);
    out[field] = value;
  };
  const drop = (field: keyof PassportFields) => {
    if (!out[field]) return;
    dropped.push(field);
    out[field] = '';
  };

  if (mrz) {
    set('dateOfBirth', mrz.dateOfBirth);
    set('passportExpiryDate', mrz.expiryDate);
    if (mrz.passportNumber) set('passportNumber', mrz.passportNumber);
    if (mrz.gender) set('gender', mrz.gender);
    if (!out.nationality) set('nationality', mrz.nationality);
    out.mrz2 = mrz.line2;
  } else {
    if (!dateIn(out.dateOfBirth, printed)) drop('dateOfBirth');
    if (!dateIn(out.passportExpiryDate, printed)) drop('passportExpiryDate');
    if (!compact(printed).includes(compact(out.passportNumber))) {
      drop('passportNumber');
    }
  }

  // Names: the MRZ decides. The answer stays only when it is the same name
  // with accents, or a printed name the MRZ had to cut off.
  for (const [field, fromMrz] of [
    ['lastName', mrz?.surname],
    ['firstName', mrz?.givenNames],
  ] as const) {
    if (!fromMrz) continue;
    const value =
      field === 'firstName' && !TITLE.test(`${fromMrz} `)
        ? out.firstName.replace(TITLE, '')
        : out[field];
    const cutOff =
      compact(transliterate(value)).startsWith(compact(fromMrz)) &&
      wordsIn(value, folded);
    set(field, sameName(value, fromMrz) || cutOff ? value : fromMrz);
  }
  if (mrz?.line1) out.mrz1 = mrz.line1;

  // Never in the MRZ: printed on the page, or the client types it.
  if (
    !dateIn(out.passportIssueDate, printed) ||
    (out.passportExpiryDate && out.passportIssueDate >= out.passportExpiryDate)
  ) {
    drop('passportIssueDate');
  }
  if (!someWordIn(out.placeOfBirth, folded)) drop('placeOfBirth');

  return {
    data: out,
    check: {
      mrzFound: !!mrz,
      mrzNameFound: !!mrz?.surname,
      printedChars: compact(printed).length,
      corrected,
      dropped,
    },
  };
}
