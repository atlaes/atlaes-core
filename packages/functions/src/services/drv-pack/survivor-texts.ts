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

/** Fields of the case screen that are not the client's on such a case. */
export const SURVIVOR_FIELD_LABELS: Record<string, string> = {
  identifier: 'Versicherungsnummer der versicherten Person',
  leftGermany: 'Wegzug der versicherten Person aus Deutschland',
};

/**
 * What {{client}}, {{dateOfBirth}} and {{insuranceNumber}} stand for in the
 * short letter of a second application: two people, each one named.
 */
export function survivorLetterFacts(d: {
  client: string;
  dateOfBirth: string | null;
  insured: string;
  insuredDateOfBirth: string | null;
  dateOfDeath: string | null;
  vsnr: string | null;
}): {
  client: string;
  dateOfBirth: string | null;
  insuranceNumber: string | null;
} {
  const insured = [
    d.insured,
    d.insuredDateOfBirth && `geboren am ${d.insuredDateOfBirth}`,
    d.dateOfDeath && `verstorben am ${d.dateOfDeath}`,
  ]
    .filter(Boolean)
    .join(', ');
  return {
    client: `${d.client} (antragstellende hinterbliebene Person)`,
    dateOfBirth: d.dateOfBirth && `${d.dateOfBirth} (antragstellende Person)`,
    insuranceNumber: d.vsnr && `${d.vsnr} (versicherte Person: ${insured})`,
  };
}

/** The paragraph of the cover letter that names client and insured person. */
export function survivorCoverIntro(d: {
  client: { firstName: string; lastName: string };
  insured: { firstName: string; lastName: string };
  /** DD.MM.YYYY */
  dateOfBirth: string;
  dateOfDeath: string;
  /** As on the record; '' when it is not known. */
  vsnr: string;
  /** The enclosed form, when it is another one than the V0901. */
  formName?: string;
}): string {
  const number = d.vsnr
    ? `, Versicherungsnr. ${d.vsnr}.`
    : '. Die Versicherungsnummer liegt unserer Mandantschaft nicht vor. Wir bitten, das Versicherungskonto anhand der Angaben im Antrag (Name, Geburtsdatum, Geburtsort und letzte Anschrift in Deutschland) zuzuordnen.';
  return (
    `in der vorbezeichneten Angelegenheit zeigen wir die anwaltliche Vertretung von ${clientNameLastFirst(d.client)} an. ` +
    `Versicherte Person ist ${clientNameLastFirst(d.insured)}, geboren am ${d.dateOfBirth}, verstorben am ${d.dateOfDeath}${number} ` +
    'Namens und in Vollmacht unserer Mandantschaft überreichen wir Ihnen beiliegend einen Antrag auf Beitragserstattung an Hinterbliebene bei Aufenthalt im Ausland ' +
    `(${d.formName ?? 'V0901, Ziffer 1.2'}) sowie die folgenden Dokumente:`
  );
}
