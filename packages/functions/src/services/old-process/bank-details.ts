/**
 * Free text about the old process may hold a bank account number that
 * nobody here needs. Pure. Wider than a check of valid IBANs on purpose: a
 * mistyped one is a bank detail too.
 */

export const BLANKED = '[account number removed]';

// Two letters, two digits, then 11 to 30 characters, also in groups. No run
// of five letters, so that a sentence after "GP26" is not taken for one. An
// Aktenzeichen ("AZ 06393-26 …") and a day ("am 05.10.2026 …") start alike,
// but with a space or a colon behind the letters.
const IBAN_LIKE =
  /(?<![A-Z0-9])(?!(?:AZ|NR)[\s.:\-])(?![A-Z]{2}[\s.\-]\d{1,2}\.\d{1,2}\.\d{2})[A-Z]{2}[\s.\-]?\d{2}(?:[\s.\-/]{0,2}(?:\d|[A-Z](?![A-Z]{4}))){11,30}(?![A-Z0-9])/gi;
/** The words behind the number, which the pattern may run into. */
const WORDS_BEHIND = /(?:[\s.\-/]+[A-Z]+)+$/i;

export function blankBankDetails(text: string): string {
  return text.replace(IBAN_LIKE, (found) => {
    const words = WORDS_BEHIND.exec(found)?.[0] ?? '';
    const number = found.slice(0, found.length - words.length);
    // A few digits among short words are no account number.
    return number.replace(/\D/g, '').length < 10 ? found : BLANKED + words;
  });
}
