/**
 * Does the English working translation of a page still have the facts of
 * the German original (handover v1.2 ch. 05: "Preserve dates, amounts,
 * references, form numbers and signature and original-document
 * requirements")? Pure. It finds what is missing; it cannot tell that a
 * translation is good.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const DE_MONTHS =
  'januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember'.split(
    '|'
  );
const EN_MONTHS =
  'january|february|march|april|may|june|july|august|september|october|november|december'.split(
    '|'
  );
const monthOf = (name: string) => {
  const n = name.toLowerCase().replace('maerz', 'märz');
  return Math.max(
    DE_MONTHS.indexOf(n),
    EN_MONTHS.findIndex((m) => m === n || (n.length >= 3 && m.startsWith(n)))
  );
};

function iso(d: number, m: number, y: number): string | null {
  if (y < 100) y += 2000;
  return m >= 1 && m <= 12 && d >= 1 && d <= 31
    ? `${y}-${pad(m)}-${pad(d)}`
    : null;
}

/** Dates in German and English spelling, as YYYY-MM-DD. */
export function datesOf(text: string): Set<string> {
  const out = new Set<string>();
  const add = (d: string | null) => d && out.add(d);
  for (const m of text.matchAll(
    /(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/g
  ))
    add(iso(+m[1], +m[2], +m[3]));
  for (const m of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g))
    add(iso(+m[3], +m[2], +m[1]));
  for (const m of text.matchAll(
    /(?<!\d)(\d{1,2})(?:\.|st|nd|rd|th)?\s+(?:of\s+)?([A-Za-zä]{3,9})\.?,?\s+(\d{4})/g
  ))
    if (monthOf(m[2]) >= 0) add(iso(+m[1], monthOf(m[2]) + 1, +m[3]));
  for (const m of text.matchAll(
    /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/g
  ))
    if (monthOf(m[1]) >= 0) add(iso(+m[2], monthOf(m[1]) + 1, +m[3]));
  return out;
}

const cents = (raw: string): number | null => {
  const last = Math.max(raw.lastIndexOf(','), raw.lastIndexOf('.'));
  const decimals = last >= 0 && raw.length - last === 3;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  return decimals ? Number(digits) : Number(digits) * 100;
};

const MONEY = '\\d{1,3}(?:[.,\\s]\\d{3})*(?:[.,]\\d{2})?|\\d+(?:[.,]\\d{2})?';
/** Amounts with a currency, in cents. */
export function amountsOf(text: string): Set<number> {
  const out = new Set<number>();
  for (const re of [
    new RegExp(`(?<![\\d.,])(${MONEY})(?![\\d.,]*\\d)\\s?(?:€|EUR|Euro)`, 'gi'),
    new RegExp(`(?:€|EUR)\\s?(${MONEY})(?![\\d.,]*\\d)`, 'gi'),
  ])
    for (const m of text.matchAll(re)) {
      const value = cents(m[1].trim());
      if (value !== null) out.add(value);
    }
  return out;
}

const compact = (s: string) => s.replace(/[\s./-]/g, '').toUpperCase();

/** Insurance numbers, file numbers, IBANs and other long references. */
export function referencesOf(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(
    /\b\d{2}\s{0,2}\d{6}\s{0,2}[A-Z]\s{0,2}\d{2}\s?\d\b|\b\d{5}-\d{2}\b|\b[A-Z]{2}\d{2}(?:\s?\d{4}){3,7}(?:\s?\d{1,3})?\b|\b(?=[A-Z0-9/-]*\d{5})[A-Z0-9]+(?:[/-][A-Z0-9]+)*\b/g
  ))
    out.add(compact(m[0]));
  return [...out];
}

export const formsOf = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(/\b([VRSAG])\s?(\d{4})\b/g)].map((m) => m[1] + m[2])
  ),
];

/** What the translation lost, in words for staff. Empty: nothing found. */
export function lostInTranslation(
  original: string,
  translation: string
): string[] {
  const lost: string[] = [];
  const dates = datesOf(translation);
  for (const d of datesOf(original))
    if (!dates.has(d)) lost.push(`The date ${d} is missing`);
  const amounts = amountsOf(translation);
  for (const a of amountsOf(original))
    if (!amounts.has(a))
      lost.push(`The amount EUR ${(a / 100).toFixed(2)} is missing`);
  const flat = compact(translation);
  for (const f of formsOf(original))
    if (!flat.includes(f)) lost.push(`The form number ${f} is missing`);
  // Without the number itself: this text is stored beside the letter.
  const refs = referencesOf(original).filter((r) => !flat.includes(r));
  if (refs.length)
    lost.push(
      refs.length === 1
        ? 'A reference number is missing or changed'
        : `${refs.length} reference numbers are missing or changed`
    );
  if (
    /unterschr|unterzeichn/i.test(original) &&
    !/\bsign(?:ed|s|ing|ature|atures)?\b/i.test(translation)
  )
    lost.push('What the letter says about a signature is missing');
  if (
    /im original|originaldokument|originalunterlagen|urschrift/i.test(
      original
    ) &&
    !/\boriginals?\b/i.test(translation)
  )
    lost.push('What the letter says about original documents is missing');
  if (
    /beglaubigt/i.test(original) &&
    !/certified|notari[sz]ed/i.test(translation)
  )
    lost.push('What the letter says about certified copies is missing');
  return lost;
}
