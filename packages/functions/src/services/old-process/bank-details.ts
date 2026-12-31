/**
 * Free text of staff and of old records may hold a bank account number that
 * nobody here needs. Pure. Wider than a check of valid IBANs on purpose: a
 * mistyped one is a bank detail too.
 *
 *  1. A valid IBAN in any spelling, also glued to a word before or behind.
 *  2. What is written like an IBAN, also with a wrong or missing digit.
 *  3. A number behind "IBAN", "Konto", "account no.", "BLZ" and the like.
 */

export const BLANKED = '[account number removed]';

/** Length of an IBAN by country (IBAN registry). */
const LENGTHS: Record<string, number> = Object.fromEntries(
  (
    'NO15 BE16 DK18 FI18 FK18 FO18 GL18 NL18 SD18 MK19 SI19 AT20 BA20 EE20 ' +
    'KZ20 LT20 LU20 MN20 XK20 CH21 HR21 LI21 LV21 BG22 BH22 CR22 DE22 GB22 ' +
    'GE22 IE22 ME22 RS22 VA22 AE23 GI23 IL23 IQ23 OM23 SO23 TL23 AD24 CZ24 ' +
    'ES24 MD24 PK24 RO24 SA24 SE24 SK24 TN24 VG24 LY25 PT25 ST25 IS26 TR26 ' +
    'BI27 DJ27 FR27 GR27 IT27 MC27 MR27 SM27 AL28 AZ28 BY28 CY28 DO28 GT28 ' +
    'HN28 HU28 LB28 NI28 PL28 SV28 BR29 EG29 PS29 QA29 UA29 JO30 KW30 MU30 ' +
    'YE30 MT31 SC31 LC32 RU33'
  )
    .split(' ')
    .map((x) => [x.slice(0, 2), Number(x.slice(2))])
);

const validIban = (iban: string): boolean => {
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (l) =>
    String(l.charCodeAt(0) - 55)
  );
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
};

/** Written with anything short between the characters. */
const GAP = /^[\s.\-/_:,'()\u2010-\u2015]{0,3}$/;

function blankValid(text: string): string {
  const at = [...text.matchAll(/[A-Za-z0-9]/g)].map((m) => m.index!);
  const chars = at.map((i) => text[i].toUpperCase()).join('');
  const gap = (n: number) => text.slice(at[n] + 1, at[n + 1]);
  let out = '';
  let done = 0;
  for (let i = 0; i < at.length; i++) {
    const length = LENGTHS[chars.slice(i, i + 2)];
    if (!length || i + length > at.length) continue;
    const iban = chars.slice(i, i + length);
    if (!/^[A-Z]{2}\d\d/.test(iban)) continue;
    // The end of a word is no country: "case 12 …".
    const glued = i > 0 && gap(i - 1) === '' && /[A-Z]/.test(chars[i - 1]);
    if (glued && (gap(i) || gap(i + 1))) continue;
    let whole = true;
    for (let n = i; whole && n < i + length - 1; n++) whole = GAP.test(gap(n));
    if (!whole || !validIban(iban)) continue;
    out += text.slice(done, at[i]) + BLANKED;
    done = at[i + length - 1] + 1;
    i += length - 1;
  }
  return out + text.slice(done);
}

// Two letters, two digits, then 11 to 30 characters, also in groups. No run
// of five letters, so that a sentence after "GP26" is not taken for one. An
// Aktenzeichen ("AZ 06393-26 …") and a day ("am 05.10.2026 …") start alike,
// but with a space or a colon behind the letters.
const IBAN_LIKE =
  /(?<=(?<![A-Z0-9])IBAN|(?<![A-Z0-9]))(?!(?:AZ|NR)[\s.:\-])(?![A-Z]{2}[\s.\-]\d{1,2}\.\d{1,2}\.\d{2})[A-Z]{2}[\s.\-_:]?\d[\s.\-_]?\d(?:[\s.\-/_:]{0,2}(?:\d|[A-Z](?![A-Z]{4}))){11,30}(?!\d)/gi;
/** The words behind the number, which the pattern may run into. */
const WORDS_BEHIND = /(?:[\s.\-/_:]+[A-Z]+)+$/i;

/** A number that is announced; no day, amount or VSNR behind such a word. */
const ANNOUNCED =
  /(?<![A-Z])((?:IBAN|KONTO(?:NUMMER|[\s\-]?NR)?|KTO\.?(?:[\s\-]?NR)?|ACCOUNT(?:\s(?:NO|NR|NUMBER))?|ACCT|A\/C(?:\sNO)?|BLZ|BANKLEITZAHL|SORT\s?CODE)[\s.:#\-_]*)(?!\d{1,2}\.\d{1,2}\.\d{2})(?!\d{4}-\d{2}-\d{2}(?!\d))\d(?:[\s.\-/_]{0,2}\d){4,33}(?![\dA-Z]|,\d)(?!\s?[A-Z]\s?\d{3})/gi;

export function blankBankDetails(text: string): string {
  return blankValid(text)
    .replace(IBAN_LIKE, (found) => {
      const words = WORDS_BEHIND.exec(found)?.[0] ?? '';
      const number = found.slice(0, found.length - words.length);
      // A few digits among short words are no account number.
      return number.replace(/\D/g, '').length < 10 ? found : BLANKED + words;
    })
    .replace(ANNOUNCED, `$1${BLANKED}`);
}

/** For a field that holds a number of its own: what is left, or nothing. */
export function withoutBankDetails(value: string): string | null {
  const clean = blankBankDetails(value);
  if (clean === value) return value;
  const rest = clean.replaceAll(BLANKED, ' ').replace(/\s+/g, ' ').trim();
  return /\d/.test(rest) ? rest : null;
}
