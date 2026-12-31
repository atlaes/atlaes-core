/**
 * Is there anything in a payment text that may be a reference, although no
 * rule can read it (launch handover ch. 07)? Pure.
 *
 * A mistyped Aktenzeichen ("6393-26"), an insurance number that is a digit
 * short or a bare "AZ" is not "no reference". The rule that books on name
 * and amount is only for texts without any, so in doubt this says yes, and
 * a person looks. The same goes for words without a number in the field for
 * the reference ("Rente Erstattung"). Only numbers that cannot be a reference are left out:
 * dates, years, paragraphs of the law and amounts.
 */

import { normalizeText } from './match';

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0?[1-9]|1[0-2])';
const YEAR = '(?:19[5-9]\\d|20[0-4]\\d)';
/** Not part of a longer number or of a chain like 06393-26. */
const alone = (body: string) =>
  new RegExp(
    `(?<![A-Z0-9])(?<!\\d[-./])(?:${body})(?![A-Z0-9])(?![-./]\\d)`,
    'g'
  );

const HARMLESS = [
  /(?:EUR|€)\s?\d[\d.]*,\d{2}(?!\d)/g,
  /(?<![\d.,])\d[\d.]*,\d{2}\s?(?:EUR|€)/g,
  alone(`${DAY}\\.\\s?${MONTH}\\.\\s?(?:${YEAR}|\\d{2})`),
  alone(`${DAY}/${MONTH}/${YEAR}`),
  alone(`${YEAR}-${MONTH}-${DAY}`),
  alone(`${MONTH}[./]${YEAR}`),
  /(?:§+|\bPAR(?:AGRAPH)?\b\.?|\bABS(?:ATZ)?\b\.?)\s?\d{1,3}[A-Z]?(?![A-Z0-9])(?![-./]\d)/g,
  alone('\\d{1,3}\\s(?:ABS|SGB)(?:\\s?\\d{1,2})?'),
  alone(YEAR),
];

/** A word that announces a reference, also when none follows. */
const ANNOUNCED =
  /(?<![A-Z])(?:A\.?\s?Z\.?|AKTENZEICHEN|(?:UNS(?:ER|\.)?|IHR)E?\s*ZEICHEN|V\.?S\.?N\.?R|R\.?V\.?\s?-?NR|VERSICHERUNGS(?:NR|NUMMER)|VERS\.?\s?-?NR)(?![A-Z])/;

/** The same for the Aktenzeichen alone. */
const ANNOUNCED_AZ =
  /(?<![A-Z])(?:A\.?\s?Z\.?|AKTENZEICHEN|(?:UNS(?:ER|\.)?|IHR)E?\s*ZEICHEN)(?![A-Z])/;

/** Nearly an Aktenzeichen (6393-26, 06999-2026), nearly an insurance number. */
const LOOKS_LIKE =
  /(?<!\d)\d{3,7}\s?[-/.]\s?(?:20)?\d{2}(?!\d)|(?<!\d)(?:\d[\s.\-/]?){6,9}[A-Z][\s.\-/]?\d{1,4}(?!\d)/;

/** One spelling for every dash a bank uses. */
export const plainDashes = (text: string): string =>
  text.replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-');

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text without what is known: read references and names. */
function without(text: string, known: string[]): string {
  let rest = plainDashes(text).toUpperCase();
  for (const k of known) {
    const parts = normalizeText(k).trim().split(' ').filter(Boolean);
    if (parts.length)
      rest = rest.replace(
        new RegExp(
          `(?<![A-Z0-9])(?:0{6,}[-/ ]\\s?)?${parts.map(escaped).join('[^A-Z0-9]*')}(?![A-Z0-9])`,
          'g'
        ),
        ' '
      );
  }
  for (const h of HARMLESS) rest = rest.replace(h, ' ');
  return rest;
}

/** The field for the reference holds something: a letter or a digit. */
export const hasReferenceText = (reference: string | null): boolean =>
  /[\p{L}\p{N}]/u.test(reference ?? '');

/** More than what is known (names), days and amounts, also only a word. */
export const hasOtherText = (text: string, known: string[]): boolean =>
  hasReferenceText(
    without(
      text,
      known.flatMap((k) => [k, ...normalizeText(k).split(' ')])
    )
  );

/** Anything that may be a reference is left in the text. */
export function hasUnclearReference(text: string, known: string[]): boolean {
  const rest = without(text, known);
  return /\d/.test(rest) || ANNOUNCED.test(rest);
}

/** Beside a VSNR that was read: an Aktenzeichen that was not. */
export function hasUnreadAz(text: string, known: string[]): boolean {
  const rest = without(text, known);
  return LOOKS_LIKE.test(rest) || ANNOUNCED_AZ.test(rest);
}

/** The same beside a reference that was read: only what looks like one. */
export const hasSecondReference = (text: string, known: string[]): boolean =>
  LOOKS_LIKE.test(without(text, known));
