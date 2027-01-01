/** Which date is the date of the letter. Every text here is invented. */
import { describe, expect, it } from 'vitest';
import { readLetterFacts } from '../drv-letters/read-facts';
import { extractLetterFields } from './extract';
import { firstDateIn, pickLetterDate } from './letter-date';

const office = 'Deutsche Rentenversicherung Nord\n23544 Lübeck\n\n';
const dear = '\n\nSehr geehrte Frau Beispiel,\n\n';
const bye = '\n\nMit freundlichen Grüßen\nIhre Rentenversicherung\n';

describe('the date of a letter', () => {
  it.each<[string, string, string | null]>([
    [
      'the place line, not the date of birth below it',
      `${office}Berlin, den 04.01.2027\nGeburtsdatum: 12.05.1991${dear}Text`,
      '2027-01-04',
    ],
    [
      'the place line, not the date of birth above it',
      `${office}Geburtsdatum: 12.05.1991\nBerlin, den 04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'the label "Datum", with the date of birth first',
      `${office}Geburtsdatum: 12.05.1991\nDatum: 04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'the label in a table',
      `${office}| Datum |\n| --- |\n| 04.01.2027 |${dear}Text`,
      '2027-01-04',
    ],
    [
      'the month in words',
      `${office}Lübeck, den 4. Januar 2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'the place without "den"',
      `${office}Lübeck, 04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    ['a date on its own', `${office}04.01.2027${dear}Text`, '2027-01-04'],
    [
      'the label before the place line',
      `${office}Lübeck, den 05.01.2027\nDatum: 04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'not the date of our own letter',
      `${office}Ihr Schreiben vom 03.11.2026\nLübeck, 04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'not a deadline in the head',
      `${office}Antwort bis Freitag, den 15.01.2027\n04.01.2027${dear}Text`,
      '2027-01-04',
    ],
    [
      'not a deadline in the text',
      `${office}Lübeck, den 04.01.2027${dear}Bitte antworten Sie bis zum 15.01.2027.${bye}`,
      '2027-01-04',
    ],
    [
      'not the date on an enclosed form',
      `${office}Lübeck, den 04.01.2027${dear}Text${bye}\nV0800\nAntrag auf Feststellung von Kindererziehungszeiten\nDatum: 20.12.2026`,
      '2027-01-04',
    ],
    [
      'below the salutation, when it is clearly labelled',
      `${office}Sehr geehrte Frau Beispiel,\nText\nDatum: 04.01.2027${bye}`,
      '2027-01-04',
    ],
    [
      'unknown: only a date of birth',
      `${office}Geburtsdatum: 12.05.1991${dear}Text`,
      null,
    ],
    [
      'unknown: "geboren am"',
      `${office}Mei Beispiel, geboren am 12.05.1991${dear}Text`,
      null,
    ],
    [
      'unknown: a name with the date of birth',
      `${office}Betr.: Frau Mei Beispiel, 12.05.1991${dear}Text`,
      null,
    ],
    [
      'unknown: the day of birth of the insurance number',
      `${office}Versicherungsnummer 11 120591 Q 501\nDatum 12.05.1991${dear}Text`,
      null,
    ],
    [
      'unknown: only a deadline',
      `${office}Antwort bis: 15.01.2027${dear}Bitte antworten Sie bis Freitag, den 15.01.2027.`,
      null,
    ],
    [
      'unknown: only the date on an enclosed form',
      `${office.trim()}${dear}Text${bye}\nV0800\nDatum: 20.12.2026`,
      null,
    ],
    // From the review: birth dates in other forms, and tables.
    ...[
      'Geb. Datum: 12.05.2019',
      'Geb.-Datum: 12.05.2019',
      'Geb. 12.05.2019',
      'Geb.: 12.05.2019',
      'geboren am 12.05.2019',
      'geboren in Kiel am 12.05.2019',
      'Geburtsdatum 12.05.2019',
      'Date of birth: 12.05.2019',
      'Muster, Mei, 12.05.2019',
      'Frau Mei Muster\n12.05.2019',
      '| Name | Geburtsdatum |\n| --- | --- |\n| Muster, Mei | 12.05.2019 |',
      'Name\nGeburtsdatum\nMuster, Mei\n12.05.2019',
      // Any layout: too old to be the date of a new letter.
      'Mei Muster, 12.05.1991',
      'Datum: 12.05.1991',
      'Kiel, den 12.05.1991',
      '12.05.1991',
      // Two headings, one value: nobody can tell.
      '| Ihr Schreiben vom | Datum |\n| --- | --- |\n| 03.11.2026 | |',
    ].map((line): [string, string, null] => [
      `unknown: only "${line.replace(/\n/g, ' / ')}"`,
      `${office}${line}${dear}Text`,
      null,
    ]),
    ...[
      '| Geburtsdatum | Datum |\n| --- | --- |\n| 12.05.1991 | 04.01.2027 |',
      'Geburtsdatum Datum\n12.05.1991 04.01.2027',
      'Geburtsdatum\nDatum\n12.05.1991\n04.01.2027',
      '| Ihr Schreiben vom | Datum |\n| --- | --- |\n| 03.11.2026 | 04.01.2027 |',
      'Ihr Schreiben vom Datum\n03.11.2026 04.01.2027',
      'Ihr Schreiben vom: Datum: 03.11.2026 04.01.2027',
      '| Datum | Geburtsdatum |\n| --- | --- |\n| 04.01.2027 | 12.05.2019 |',
      '| Geburtsdatum | 12.05.2019 |\n| Datum | 04.01.2027 |',
      'Muster, Mei, 12.05.2019\nLübeck, 04.01.2027',
      'Geb. Datum: 12.05.2019\nLübeck, den 04.01.2027',
    ].map((lines): [string, string, string] => [
      `the right one of "${lines.replace(/\n/g, ' / ')}"`,
      `${office}${lines}${dear}Text`,
      '2027-01-04',
    ]),
    [
      'none on a completed form',
      'V0900\nAntrag auf Beitragserstattung\nGeburtsdatum: 12.05.1991\nDatum: 20.12.2026\nUnterschrift',
      null,
    ],
    [
      'none on a blank form',
      'A0111\nFragebogen zur Klärung\nStand: 01.07.2026\nOrt, Datum',
      null,
    ],
  ])('%s', (_, text, date) => {
    expect(pickLetterDate(text)).toBe(date);
    // The queue and the review go by the same rule.
    expect(extractLetterFields(text).letterDate).toBe(date);
    expect(readLetterFacts([text]).issueDate).toBe(date);
  });

  it('a form stays without one when its number is on another page', () => {
    const r = readLetterFacts([
      'Antrag auf Beitragserstattung\nLübeck, den 20.12.2026',
      'V0900\nSeite 2',
    ]);
    expect(r).toMatchObject({ state: 'blank_form', issueDate: null });
  });

  it('a deadline is still read as such', () => {
    expect(firstDateIn('15. Januar 2027')).toBe('2027-01-15');
    expect(
      readLetterFacts([
        `${office}Lübeck, den 04.01.2027${dear}Bitte senden Sie den Reisepass bis zum 20.01.2027.`,
      ]).deadline
    ).toBe('2027-01-20');
  });
});
