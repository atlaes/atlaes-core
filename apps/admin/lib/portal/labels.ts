/**
 * German names for the fixed values the API sends in English, for the
 * law-firm portal only. The staff admin keeps its own labels.
 */

import { count } from './format';

/** "Versicherungsnummer" or, for company pensions, "Vertragsnummer". */
export function identifierLabel(label: string | undefined): string {
  return !label || label === 'VSNR' ? 'Versicherungsnummer' : 'Vertragsnummer';
}

/** Documents of the pack; the form codes stay. */
const DOCUMENTS: Record<string, string> = {
  cover: 'Anschreiben mit Aktenzeichen',
  poa: 'Vollmacht',
  reply: 'Rückantwort',
  payslip: 'Kopie der Gehaltsabrechnung',
  id: 'Ausweiskopie',
};

export function documentLabel(d: { key?: string; label: string }): string {
  // The 60+ months form has its own name on the case; keep it.
  if (d.key === 'reply' && /^Willenserklärung/.test(d.label)) return d.label;
  return (d.key && DOCUMENTS[d.key]) || d.label;
}

/** Packages without a list of their own. */
const VBL_DOCUMENTS = [
  'Anschreiben mit Aktenzeichen',
  'V0901 – Antrag auf Beitragserstattung',
  'A1310 – Zahlungserklärung',
  'Vollmacht',
  'A1002 – Lebensbescheinigung',
  'Rückantwort',
  'Kopie der Gehaltsabrechnung',
  'Ausweiskopie',
];
const BAV_DOCUMENTS = ['Anschreiben mit Aktenzeichen', 'Vollmacht', 'Anlagen'];

/**
 * "Enthaltene Dokumente": the pack's own list from the API. A DRV pack
 * whose contents are not known yet has none; nothing is guessed.
 */
export function packContentLabels(claim: {
  caseType?: string;
  pack?: { documents?: { key: string; label: string }[] | null };
}): string[] {
  const docs = claim.pack?.documents;
  if (docs?.length) return docs.map(documentLabel);
  if (claim.caseType === 'bav_cashout') return BAV_DOCUMENTS;
  return claim.caseType === 'vbl_refund' ? VBL_DOCUMENTS : [];
}

/** The line under the listed downloads, null when all are listed. */
export function earlierDownloads(
  shown: number,
  total: number | undefined
): string | null {
  const more = (total ?? shown) - shown;
  if (more <= 0) return null;
  return `und ${count(more, 'früherer Download', 'frühere Downloads')}`;
}

const MISSING: [RegExp, string][] = [
  [/^first name/, 'Vorname'],
  [/^last name/, 'Nachname'],
  [/^date of birth/, 'Geburtsdatum'],
  [/^insurance number/, 'Versicherungsnummer'],
  [/^sex/, 'Geschlecht'],
  [/^nationality/, 'Staatsangehörigkeit'],
  [/^place of birth/, 'Geburtsort'],
  [/^current street/, 'Straße und Hausnummer'],
  [/^current postal code/, 'PLZ'],
  [/^current city/, 'Ort'],
  [/^current country/, 'Land'],
  [/^date of leaving Germany/, 'Wegzug aus Deutschland'],
  [/^last German address/, 'Letzte Anschrift in Deutschland'],
  [/^passport number/, 'Passnummer'],
  [/^German contribution months/, 'Beitragsmonate'],
];

/** Names of the missing data, each once; unknown ones as "weitere Angaben". */
export function missingDataText(missing: string[]): string {
  const names = missing.map(
    (m) => MISSING.find(([re]) => re.test(m))?.[1] ?? 'weitere Angaben'
  );
  return Array.from(new Set(names)).join(', ');
}

/** Letter classes, shown until the Posteingang drops them (task 125). */
export const LETTER_TYPES: Record<string, string> = {
  refund_decision: 'Bescheid',
  document_request: 'Anforderung von Unterlagen',
  rejection: 'Ablehnung',
  other: 'Sonstiges Schreiben',
};

/** Why a credit was or was not matched to a Mandat. */
export const MATCH_REASONS: Record<string, string> = {
  'az+name': 'Aktenzeichen und Name im Verwendungszweck',
  az: 'Aktenzeichen im Verwendungszweck',
  'vsnr+name': 'Versicherungsnummer und Name im Verwendungszweck',
  vsnr: 'Versicherungsnummer im Verwendungszweck',
  az_only: 'nur ein kurzes Aktenzeichen gefunden',
  name_only: 'nur der Name gefunden',
  ambiguous: 'mehrere Mandate passen',
  none: 'keine Versicherungsnummer und kein Name im Verwendungszweck',
};

/** "Rechnung", "Auszahlung", "Auszahlung · FX", "Teilzahlung 1 von 2 · …". */
export function transferLabel(line: {
  kind: 'atlaes' | 'client';
  route?: string | null;
  part: number;
  parts: number;
}): string {
  const what =
    line.kind === 'atlaes'
      ? 'Rechnung'
      : line.route === 'B'
        ? 'Auszahlung · FX'
        : line.route === 'C'
          ? 'Auszahlung · SWIFT'
          : 'Auszahlung';
  return line.parts > 1
    ? `Teilzahlung ${line.part} von ${line.parts} · ${what}`
    : what;
}

/** What saving a transfer does, in the "Überweisung erfassen" dialog. */
export function transferHelp(
  line: {
    kind: 'atlaes' | 'client';
    route?: string | null;
    part: number;
    parts: number;
  },
  clientName: string
): string {
  if (line.kind === 'atlaes')
    return 'Sie erfassen die Überweisung an ATLAES. Es wird keine E-Mail an den Mandanten versandt.';
  if (line.part < line.parts)
    return 'Diese Teilzahlung wird erfasst. Die Auszahlung ist noch nicht abgeschlossen.';
  if (line.route === 'B')
    return 'Sie erfassen die Überweisung auf das Sammelkonto. Die Auszahlung an den Empfänger folgt separat.';
  return `Die Zahlungsübersicht wird im Kundenkonto hinterlegt. ${clientName} erhält den Link per E-Mail.`;
}
