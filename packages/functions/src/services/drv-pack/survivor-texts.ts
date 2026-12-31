/**
 * DRAFT German texts of the surviving-spouse pack (launch task 182). The law
 * firm has not approved them; the setting "survivor packs" is off until it
 * has. Everything German that only a survivor pack or its case screen says
 * stands here.
 */
import { clientNameLastFirst } from './cover-letter';

/** The enclosures only a survivor pack has, in print order. */
export const SURVIVOR_ENCLOSURES = [
  {
    role: 'death_certificate',
    label: 'Sterbeurkunde',
    en: 'death certificate',
  },
  {
    role: 'marriage_certificate',
    label: 'Heiratsurkunde',
    en: 'marriage certificate',
  },
  {
    role: 'deceased_passport',
    label: 'Kopie des Reisepasses der verstorbenen Person',
    en: 'late spouse’s passport',
  },
] as const;

export const SURVIVOR_COPY_LABELS = {
  insured: 'Versicherte Person (verstorben)',
  dateOfBirth: 'Geburtsdatum der versicherten Person',
  dateOfDeath: 'Todestag der versicherten Person',
} as const;

/** The paragraph of the cover letter that names client and insured person. */
export function survivorCoverIntro(d: {
  client: { firstName: string; lastName: string };
  insured: { firstName: string; lastName: string };
  /** DD.MM.YYYY */
  dateOfBirth: string;
  dateOfDeath: string;
  /** As on the record; '' when it is not known. */
  vsnr: string;
}): string {
  const number = d.vsnr
    ? `, Versicherungsnr. ${d.vsnr}.`
    : '. Die Versicherungsnummer liegt unserer Mandantschaft nicht vor. Wir bitten, das Versicherungskonto anhand der Angaben im Antrag (Name, Geburtsdatum, Geburtsort und letzte Anschrift in Deutschland) zuzuordnen.';
  return (
    `in der vorbezeichneten Angelegenheit zeigen wir die anwaltliche Vertretung von ${clientNameLastFirst(d.client)} an. ` +
    `Versicherte Person ist ${clientNameLastFirst(d.insured)}, geboren am ${d.dateOfBirth}, verstorben am ${d.dateOfDeath}${number} ` +
    'Namens und in Vollmacht unserer Mandantschaft überreichen wir Ihnen beiliegend einen Antrag auf Beitragserstattung an Hinterbliebene bei Aufenthalt im Ausland (V0901, Ziffer 1.2) sowie die folgenden Dokumente:'
  );
}
