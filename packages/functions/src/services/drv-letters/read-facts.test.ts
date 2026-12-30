/** Reading rules for DRV letters; every letter here is invented. */
import { describe, expect, it } from 'vitest';
import { readLetterFacts, sentencesOf, isBlank } from './read-facts';

const head = (office = 'Bund') =>
  `Deutsche\nRentenversicherung\n${office}\n\nFrau\nMei Beispiel\n\nVersicherungsnummer: 11 010190 Q 501\nDatum: 01.12.2026\n\nSehr geehrte Frau Beispiel,\n\n`;

describe('deadline', () => {
  it('finds it on a later page, with page and sentence', () => {
    const r = readLetterFacts([
      `${head()}wir bearbeiten Ihren Antrag.`,
      'Bitte senden Sie uns die Unterlagen bis spätestens zum\n15. Januar 2027 zurück.',
    ]);
    expect(r.deadline).toBe('2027-01-15');
    expect(r.deadlines).toEqual([
      expect.objectContaining({ page: 2, for: 'response', period: null }),
    ]);
    expect(r.deadlines[0].sentence).toContain('15. Januar 2027');
  });

  it('takes the earliest of several', () => {
    const r = readLetterFacts([
      `${head()}Bitte senden Sie den Reisepass bis zum 20.01.2027.\n\nBitte antworten Sie bis 10.01.2027.`,
    ]);
    expect(r.deadline).toBe('2027-01-10');
    expect(r.deadlines).toHaveLength(2);
  });

  it.each([
    'Bitte antworten Sie innerhalb von vier Wochen.',
    'Bitte senden Sie die Unterlagen binnen eines Monats nach Erhalt.',
  ])('gives no date for a period: %s', (s) => {
    const r = readLetterFacts([head() + s]);
    expect(r.deadline).toBeNull();
    expect(r.deadlines[0].period).toMatch(/wochen|monats/);
  });

  it.each([
    'Bitte senden Sie Nachweise über die Zeit vom 01.01.2027 bis 31.12.2027.',
    'Bitte senden Sie Nachweise für die Beschäftigung bis 31.12.2015.',
    'Ihr Konto wurde bis zum 31.12.2026 geprüft.',
  ])('is no deadline: %s', (s) => {
    expect(readLetterFacts([head() + s]).deadline).toBeNull();
  });

  it('keeps an objection period apart from the answer', () => {
    const r = readLetterFacts([
      `${head()}Gegen diesen Bescheid können Sie innerhalb eines Monats Widerspruch erheben.`,
    ]);
    expect(r.deadline).toBeNull();
    expect(r.deadlines[0]).toMatchObject({ for: 'objection', date: null });
  });
});

describe('kind', () => {
  it.each([
    [
      'Bescheid über die Beitragserstattung. Der Erstattungsbetrag beträgt 900,00 EUR.',
      'refund_decision',
    ],
    ['Ihr Antrag wird abgelehnt.', 'rejection'],
    ['Bitte senden Sie uns Ihre Geburtsurkunde.', 'document_request'],
    ['Erinnerung: Bitte senden Sie uns Ihre Geburtsurkunde.', 'reminder'],
    [
      'Wir haben Ihren Antrag an die Deutsche Rentenversicherung Nord abgegeben.',
      'transfer_notice',
    ],
    ['anbei erhalten Sie Ihren Versicherungsverlauf.', 'insurance_record'],
    [
      'Feststellungsbescheid nach § 149 SGB VI mit Versicherungsverlauf.',
      'clarification_decision',
    ],
    ['Sie erhalten eine Wartezeitauskunft.', 'waiting_period_info'],
    ['Bitte beachten Sie das Merkblatt A1830.', 'refund_information'],
    ['Für Sie sind keine Beitragszeiten gespeichert.', 'no_insurance_found'],
    ['wir wünschen Ihnen alles Gute.', 'other'],
  ])('%s → %s', (s, kind) => {
    expect(readLetterFacts([head() + s]).kind).toBe(kind);
  });

  it('leaves a letter that grants and refuses to a person', () => {
    const r = readLetterFacts([
      `${head()}Bescheid über die Beitragserstattung.\n\nIm Übrigen wird der Antrag abgelehnt.`,
    ]);
    expect(r.kind).toBe('other');
    expect(r.kindEvidence?.sentence).toContain('abgelehnt');
  });
});

describe('office', () => {
  it('is the sender, not a longer or shorter name', () => {
    expect(readLetterFacts([head('Rheinland-Pfalz')]).office).toBe(
      'Deutsche Rentenversicherung Rheinland-Pfalz'
    );
    expect(readLetterFacts([head('Nordbayern')]).office).toBe(
      'Deutsche Rentenversicherung Nordbayern'
    );
    expect(readLetterFacts([head('Musterland')]).office).toBeNull();
  });

  it('a transfer names the receiving office apart from the sender', () => {
    const r = readLetterFacts([
      `${head('Westfalen')}Wir haben Ihren Antrag zuständigkeitshalber an die Deutsche Rentenversicherung Nord abgegeben.`,
    ]);
    expect(r.office).toBe('Deutsche Rentenversicherung Westfalen');
    expect(r.receivingOffice).toBe('Deutsche Rentenversicherung Nord');
  });
});

describe('requested items', () => {
  it('reads a list with person, original and what is optional', () => {
    const r = readLetterFacts([
      `${head()}Bitte senden Sie uns folgende Unterlagen:\n- Kopie Ihres Reisepasses\n- Heiratsurkunde im Original\n- falls vorhanden: Abmeldebescheinigung\n- Geburtsurkunde Ihres Kindes, beglaubigt\n\nMit freundlichen Grüßen`,
    ]);
    expect(r.state).toBe('incoming_request');
    expect(
      r.requests.map((x) => [x.item, x.person, x.mandatory, x.needs])
    ).toEqual([
      ['Passport or ID card', 'client', true, []],
      ['Marriage certificate', expect.any(String), true, ['original']],
      ['Deregistration certificate', expect.any(String), false, []],
      ['Birth certificate', 'child', true, ['certified copy']],
    ]);
  });

  it('does not ask for what is not needed', () => {
    const r = readLetterFacts([
      `${head()}Bitte senden Sie uns Ihren Reisepass. Die Geburtsurkunde benötigen wir nicht mehr.`,
    ]);
    expect(r.requests.map((x) => x.item)).toEqual(['Passport or ID card']);
  });

  it('shows a request it does not know instead of dropping it', () => {
    const r = readLetterFacts([
      `${head()}Bitte senden Sie uns die Angaben zu Ihrem Zoobesuch.`,
    ]);
    expect(r.requests).toEqual([
      expect.objectContaining({ item: 'Not recognised: read it', page: 1 }),
    ]);
  });
});

describe('forms, blank and unreadable pages', () => {
  const form =
    'V0900\nAntrag auf Beitragserstattung\nZutreffendes bitte ankreuzen\nName: ';
  it('a form number alone is no request', () => {
    expect(readLetterFacts([form])).toMatchObject({
      state: 'blank_form',
      requests: [],
      deadline: null,
      forms: [{ number: 'V0900', page: 1 }],
    });
    expect(readLetterFacts([`${form}Beispiel\n11 010190 Q 501`]).state).toBe(
      'completed_response'
    );
  });

  it('says so when nothing supports a value', () => {
    expect(readLetterFacts(['abc'])).toMatchObject({
      kind: 'other',
      state: 'unclear',
      deadline: null,
      office: null,
      issueDate: null,
    });
  });

  it('names unreadable pages, not the blank back of a scan', () => {
    expect(
      readLetterFacts([head(), '![img-0.jpeg](img-0.jpeg)', '']).unreadablePages
    ).toEqual([2]);
    expect(isBlank('?')).toBe(false);
  });

  it('does not split a sentence at a date or a line break', () => {
    expect(
      sentencesOf('Bitte antworten Sie bis\nzum 1. Mai 2027. Danke.')
    ).toHaveLength(1 + 1);
  });
});
