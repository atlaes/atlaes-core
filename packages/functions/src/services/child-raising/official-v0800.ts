/**
 * Every question of the official V0800, sections 1 to 13, and where its
 * answer comes from. Made from the edition the client sent on 2 January
 * 2027; check it again line by line for another edition. The PDF itself is
 * not used (./official-forms.ts), and this is no field map: a later one can
 * start from it.
 */

/** As printed at the foot of every page. */
export const COMPARED_WITH = 'Version 39018 - EGKK 1/2020 - Stand 24.06.2020';

export interface OfficialQuestion {
  /** As printed; 1 and 2 have no numbers of their own inside. */
  nr: string;
  asks: string;
  /**
   * 'section.field' or 'section.list.field' of questions.ts,
   * 'claim.<known field>', or 'made.<entry>' (made in forms.ts).
   */
  from: readonly string[];
  /** When the client is asked; nothing: always. */
  when?: string;
  /** Why nobody asks the client. */
  notAsked?: string;
}

const q = (
  nr: string,
  asks: string,
  from: string,
  when?: string
): OfficialQuestion => ({
  nr,
  asks,
  from: from.split(' '),
  ...(when ? { when } : {}),
});
const not = (nr: string, asks: string, notAsked: string): OfficialQuestion => ({
  nr,
  asks,
  from: [],
  notAsked,
});

const ABROAD = '6.1 is yes or not known';

export const OFFICIAL_V0800: readonly OfficialQuestion[] = [
  q('1', 'Name, Vorname', 'claim.lastName claim.firstName'),
  not(
    '1',
    'Namenszusatz, Vorsatzworte, Titel',
    'Part of the name as the client confirms it.'
  ),
  q('1', 'Geburtsname, frühere Namen', 'claim.birthName claim.formerNames'),
  q('1', 'Geburtsdatum', 'claim.dateOfBirth'),
  q('1', 'Geschlecht', 'claim.sex applicant.sex', 'the claim does not hold it'),
  q(
    '1',
    'Geburtsort, Geburtsland',
    'claim.placeOfBirth applicant.birthCountry'
  ),
  q(
    '1',
    'Staatsangehörigkeit (gegebenenfalls frühere bis)',
    'claim.nationality applicant.otherCitizenships applicant.formerCitizenships'
  ),
  q(
    '1',
    'Anschrift',
    'claim.currentAddressLine1 claim.currentAddressLine2 claim.currentPostalCode claim.currentCity claim.currentCountry'
  ),
  not('1', 'Telefon, Telefax', 'Voluntary on the form.'),
  q('1', 'Versicherungsnummer', 'claim.vsnr'),
  q(
    '1',
    'Wohnsitz am 18.5.1990',
    'applicant.residence1990',
    'born on or before 18 May 1990, or date of birth not on the claim'
  ),
  q(
    '1',
    'letzter Wohnsitz im Inland: Ort',
    'claim.germanCity applicant.lastGermanTown',
    'address outside Germany, and the claim has no last German town'
  ),
  q(
    '1',
    'letzter Wohnsitz im Inland: Bundesland',
    'applicant.lastGermanState',
    'address outside Germany'
  ),
  q(
    '1',
    'Zuzug aus dem Ausland? am',
    'applicant.movedHere applicant.movedToGermany'
  ),
  q(
    '1',
    'Zuzug erfolgte aus / nach',
    'applicant.movedFrom applicant.movedFromPlace applicant.movedToPlace',
    'moved to Germany from another country'
  ),
  q(
    '2',
    'Name, Vorname des Kindes',
    'child.firstName child.lastName child.sameName child.birthLastName'
  ),
  not('2', 'Vorsatzworte zum Namen', 'Part of the name the client gives.'),
  q('2', 'Geburtsort, Geburtsstaat', 'child.birthPlace child.birthCountry'),
  q('2', 'Geburtsdatum, Sterbedatum', 'child.birthDate child.deathDate'),
  q('2', 'Stiefkind oder Pflegekind?', 'child.relation'),
  q(
    '2',
    'Von der Geburt an ununterbrochen erzogen? Beginn und Ende',
    'child.sinceBirth child.raised.from child.raised.to'
  ),
  q(
    '3.1',
    'Wohnsitz im Beitrittsgebiet',
    'residence.east residence.eastPeriods.from residence.eastPeriods.to'
  ),
  q(
    '4.1',
    'Anderes deutsches Alterssicherungssystem',
    'provision.other provision.schemes.kind provision.schemes.from provision.schemes.to provision.schemes.work provision.schemes.provider provision.schemes.address'
  ),
  q(
    '4.2',
    'Versorgung nach Erreichen einer Altersgrenze bezogen',
    'provision.drawn provision.drawnPeriods.from provision.drawnPeriods.to provision.drawnPeriods.provider'
  ),
  q(
    '4.3',
    'Abfindung an Stelle einer Nachversicherung',
    'provision.settlement provision.settlements.from provision.settlements.to provision.settlements.provider provision.settlements.reference'
  ),
  q(
    '5.1',
    'Selbständiger oder Landwirt, auch im Betrieb von Angehörigen',
    'income.selfEmployed income.activities.kind'
  ),
  q(
    '5.2',
    'Art und Umfang der Tätigkeit',
    'income.activities.from income.activities.to income.activities.work income.activities.income income.activities.currency income.activities.per income.activities.hours',
    '5.1 is yes'
  ),
  q(
    '5.3',
    'Eintrag bei der Landwirtschaftlichen Alterskasse',
    'income.activities.farmFund income.activities.farmFrom income.activities.farmTo',
    'the work in 5.1 was on a farm'
  ),
  q(
    '6.1',
    'Kind außerhalb Deutschlands erzogen',
    'abroad.abroad abroad.periods.from abroad.periods.to abroad.periods.country'
  ),
  q(
    '6.2',
    'Pflichtbeiträge zur deutschen Rentenversicherung aus dem Ausland',
    'work.contributions work.contributionPeriods.from work.contributionPeriods.to',
    ABROAD
  ),
  // Page 5 says "bitte weiter bei Ziffer 6.3" under the answers to 6.2. That
  // can hardly be meant for both, or 6.2.1 would never be reached; the form
  // does not say for which. So it is asked in every case.
  q(
    '6.2.1',
    'Beziehungen zu einem Arbeitgeber in Deutschland',
    'work.germanEmployer work.germanEmployerPeriods.from work.germanEmployerPeriods.to work.germanEmployerPeriods.explanation',
    ABROAD
  ),
  q(
    '6.3',
    'Beschäftigung, Versicherung oder Wohnen in EU, EWR, Schweiz',
    'insurance.eu insurance.euPeriods.from insurance.euPeriods.to insurance.euPeriods.country insurance.euPeriods.provider insurance.euPeriods.reference',
    `${ABROAD}, unless every country in 6.1 is outside EU, EEA, Switzerland and the United Kingdom`
  ),
  q('7.1', 'Asylberechtigter, Kontingentflüchtling …', 'refugee.recognised'),
  q('8.1', 'Vertriebener oder Spätaussiedler', 'resettler.status'),
  q(
    '8.1.1',
    'Eigenschaft abgelehnt?',
    'made.resettler.refused',
    'asked with 8.1; no answer where 8.1 is yes'
  ),
  q(
    '9.1',
    'Staatsangehörigkeit während der Erziehung in Deutschland',
    'nationality.then nationality.otherThen'
  ),
  q(
    '9.2',
    'Ausländerrechtlicher Status',
    'nationality.permit nationality.permits.issued',
    '9.1 is another citizenship, German by naturalisation, or not known'
  ),
  q(
    '10.1',
    'Überstaatliche oder zwischenstaatliche Organisation',
    'service.internationalOrg service.internationalOrgPeriods.from service.internationalOrgPeriods.to service.internationalOrgPeriods.with'
  ),
  q(
    '10.2',
    'Ausländische Streitkräfte',
    'service.foreignForces service.foreignForcesPeriods.from service.foreignForcesPeriods.to service.foreignForcesPeriods.with'
  ),
  q(
    '10.3',
    'Ausländische amtliche Vertretung',
    'service.foreignMission service.foreignMissionPeriods.from service.foreignMissionPeriods.to service.foreignMissionPeriods.with'
  ),
  q(
    '10.4',
    'Entsendung nach Deutschland',
    'service.sentToGermany service.sentToGermanyPeriods.from service.sentToGermanyPeriods.to service.sentToGermanyPeriods.employer service.sentToGermanyPeriods.place'
  ),
  q(
    '10.5',
    'Ausnahmevereinbarung',
    'service.exemption service.exemptionPeriods.from service.exemptionPeriods.to service.exemptionPeriods.issuer service.exemptionPeriods.issuedOn service.exemptionPeriods.reference'
  ),
  q(
    '11.1',
    'Gemeinsam oder allein, mit oder ohne Unterbrechung',
    'made.care.statement',
    'the applicant is not the father, a civil partner or a same-sex spouse, and not every child is a stepchild or foster child'
  ),
  q(
    '11.2',
    'Überwiegende Erziehung durch den anderen Elternteil',
    'care.otherPrimary',
    '11.1 is "together", without a break or not known if there was one'
  ),
  q(
    '11.3',
    'Der andere Elternteil und seine Bestätigung',
    'carers.name carers.birthName carers.birthDate carers.vsnr confirmation.canSign confirmation.reason confirmation.explanation',
    '11.2 is no and there was no break'
  ),
  q(
    '12.1',
    'Übereinstimmende Erklärung',
    'carers.declared carers.declaredDetails',
    'always, but not after "alone without a break" in 11.1'
  ),
  not('13.1', 'De-Mail', 'Our clients have no De-Mail: staff leave it empty.'),
  q('13.2', 'Dokumente in wahrnehmbarer Form', 'support.needed support.form'),
];
