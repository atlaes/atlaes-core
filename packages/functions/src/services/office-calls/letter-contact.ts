/**
 * The clerk a DRV letter names, with their number (handover v1.2 ch. 04:
 * "consult and confirm extracted contacts"). Pure. A proposal only: it
 * counts once a case manager has confirmed it.
 */

export interface LetterContact {
  name: string | null;
  directLine: string | null;
  extension: string | null;
}

const NAME_LABEL =
  /\b(?:auskunft erteilt|bearbeitet von|ansprechpartner(?:\s?[/:(-]{0,2}\s?in\)?)?|(?:sach)?bearbeiter(?:\s?[/:(-]{0,2}\s?in\)?)?|es schreibt ihnen|ihr kontakt)(?![a-zäöüß])\s*:?\s*(.*)$/i;
const PHONE =
  /\b(?:tel(?:efon)?|durchwahl)\b\.?\s*(?:-?nr\.?)?\s*:?\s*(\+?[\d(][\d\s/().-]*\d|\d)/i;
const EXTENSION = /\bdurchwahl\b\D{0,8}(\d{2,6})(?!\s?[\d/-])/i;
const PERSON =
  /^(?:(?:herrn?|frau)\s+)?(?:dr\.?\s+)?\p{Lu}[\p{L}.'-]+(?:\s+(?:von|van|zu|de|der|\p{Lu}[\p{L}.'-]*)){0,3}$/u;
const NOT_A_NAME = /telefon|durchwahl|zimmer|raum|fax|e-?mail|datum|zeichen/i;

/** How many lines below the label still belong to the contact block. */
const BLOCK = 8;

function personIn(text: string | undefined): string | null {
  const t = (text ?? '').trim().replace(/[,;:]+$/, '');
  return t.length <= 80 && PERSON.test(t) && !NOT_A_NAME.test(t) ? t : null;
}

export function contactFromLetter(text: string | null): LetterContact | null {
  if (!text) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/[*#_|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
  const at = lines.findIndex((l) => NAME_LABEL.test(l));
  if (at < 0) return null;
  const rest = NAME_LABEL.exec(lines[at])?.[1] ?? '';
  const name = rest ? personIn(rest) : personIn(lines[at + 1]);
  if (!name) return null;
  const block = lines.slice(at, at + BLOCK);
  const pick = (re: RegExp) =>
    block.map((l) => re.exec(l)?.[1]?.trim()).find(Boolean) ?? null;
  const extension = pick(EXTENSION);
  const phone = pick(PHONE);
  return {
    name,
    directLine: phone && phone.replace(/\D/g, '').length > 6 ? phone : null,
    extension,
  };
}
