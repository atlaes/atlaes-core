import { describe, expect, it } from 'vitest';
import {
  classifyLetter,
  extractLetterDate,
  extractLetterFields,
  extractName,
  hasRejectionWording,
  matchLetter,
  type LetterCandidate,
} from './extract';
import { SPECIMEN_LETTERS } from './specimens';

// Specimen OCR texts (invented people, published example numbers only).
//   pnpm vitest run src/services/law-firm-letters/extract.test.ts

const cand = (
  p: Partial<LetterCandidate> & { claimId: string }
): LetterCandidate => ({
  firstName: null,
  lastName: null,
  birthName: null,
  vsnr: null,
  svNummer: null,
  lawFirmRef: null,
  ...p,
});

const SHARMA = cand({
  claimId: 'c-sharma',
  firstName: 'Anita',
  lastName: 'Sharma',
  vsnr: '10 140388 S 501',
  lawFirmRef: '06152-26',
});
const OKAFOR = cand({
  claimId: 'c-okafor',
  firstName: 'Joseph',
  lastName: 'Okafor',
  vsnr: '45020790O213',
  lawFirmRef: '06160-26',
});
const SHARMA_2 = cand({
  claimId: 'c-sharma-2',
  firstName: 'Anita',
  lastName: 'Sharma',
  vsnr: '23110591C118',
});

describe('extractLetterFields', () => {
  it('reads VSNR (spaced or not), AZ, addressee and letter date', () => {
    const f = extractLetterFields(SPECIMEN_LETTERS.refundDecision.text);
    expect(f.vsnr).toEqual(['10140388S501']);
    expect(f.az).toEqual(['06152-26']);
    expect(f.name).toBe('Anita Sharma');
    expect(f.letterDate).toBe('2026-10-02');
  });

  it('reads a run-together VSNR and a written-out month', () => {
    const f = extractLetterFields(SPECIMEN_LETTERS.documentRequest.text);
    expect(f.vsnr).toEqual(['45020790O213']);
    expect(f.letterDate).toBe('2026-09-14');
  });

  it('ignores a birth date when looking for the letter date', () => {
    expect(
      extractLetterDate('Versicherte: Max Muster, geboren 17.08.1939\n')
    ).toBeNull();
    expect(extractLetterDate('Berlin, den 3.11.2026\ngeb. 01.01.1980')).toBe(
      '2026-11-03'
    );
  });

  it('finds a labelled name', () => {
    expect(extractName('Versicherter: Joseph Okafor\nText')).toBe(
      'Joseph Okafor'
    );
    expect(extractName('Herrn Joseph Okafor\n')).toBe('Joseph Okafor');
    expect(extractName('Nothing here')).toBeNull();
  });

  it('names the client, not the lawyer the letter is addressed to', () => {
    const toFirm =
      'Frau\nKatja Chudoba\nVividius Rechtsanwälte\n10961 Berlin\n';
    for (const subject of [
      'Betr.: Herr Max Muster\nwohnhaft in Teststr. 49, SEOUL',
      'Betr.: Herr\nwohnhaft in\nMax Muster\nTeststr. 49',
      'Betr.: Herr Max Muster wohnhaft in Teststr. 49',
      '**Betr.:** Herr Max Muster',
    ]) {
      expect(
        extractName(`${toFirm}${subject}\nSehr geehrte Frau Chudoba,`)
      ).toBe('Max Muster');
    }
  });

  it('shows no name rather than the lawyer when no client is named', () => {
    expect(
      extractName('Frau\nKatja Chudoba\nVividius Rechtsanwälte\nBerlin')
    ).toBeNull();
    expect(extractName('Frau Katja Chudoba\nBerlin')).toBeNull();
  });
});

describe('classifyLetter', () => {
  it.each([
    ['refundDecision', 'refund_decision'],
    ['documentRequest', 'document_request'],
    ['rejection', 'rejection'],
    ['other', 'other'],
  ] as const)('%s → %s', (key, type) => {
    expect(classifyLetter(SPECIMEN_LETTERS[key].text)).toBe(type);
  });

  it('rejection and refund wording together → staff decide', () => {
    expect(
      classifyLetter(
        'Bescheid über die Beitragserstattung\nIhr Antrag wird abgelehnt.'
      )
    ).toBe('other');
    expect(
      classifyLetter(
        'Bescheid über die Beitragserstattung\nEin Erstattungsbetrag steht Ihnen nicht zu.'
      )
    ).toBe('other');
    expect(
      classifyLetter(
        'Bescheid über die Beitragserstattung\nIhnen werden 4.100,00 EUR erstattet.\nDie Erstattung des Arbeitgeberanteils wird abgelehnt.'
      )
    ).toBe('other');
  });
});

describe('negated amounts and rejection wording', () => {
  it.each([
    'Ein Erstattungsbetrag steht Ihnen nicht zu.',
    'Ihnen steht ein Erstattungsbetrag nicht zu.',
    'Es ergibt sich kein Erstattungsbetrag.',
  ])('%s → other', (text) => {
    expect(classifyLetter(text)).toBe('other');
    expect(hasRejectionWording(text)).toBe(true);
  });

  const TITLE = 'Bescheid über die Beitragserstattung\n';
  it.each([
    'Ihrem Antrag können wir nicht entsprechen.',
    'Ihrem Antrag vom 12.03.2026 nach § 210 Abs. 1 SGB VI können wir leider nicht entsprechen.',
    'Die Voraussetzungen für die Erstattung nach § 210 Abs. 1a SGB VI sind nicht erfüllt.',
    'Eine Erstattung ist daher derzeit nicht möglich.',
    'Daher ist eine Erstattung der Beiträge nicht möglich.',
    'Ein Anspruch auf Erstattung besteht nicht.',
    'Ihr Antrag muss aus diesem Grund zurückgewiesen werden.',
    'Wir heben den Bescheid vom 12. März 2026 auf.',
    'Der Bescheid vom 12.03.2026 wird aufgehoben.',
  ])('refusal: %s', (text) => {
    expect(classifyLetter(text)).toBe('rejection');
    expect(classifyLetter(TITLE + text)).toBe('other');
    expect(hasRejectionWording(TITLE + text)).toBe(true);
  });

  it.each([
    'Der Erstattungsbetrag beträgt 0,00 EUR.',
    'Erstattungsbetrag: 0 EUR',
    'Erstattungsbetrag: EUR 0,00',
  ])('nothing is paid: %s', (text) => {
    expect(classifyLetter(text)).toBe('other');
    expect(classifyLetter(TITLE + text)).toBe('other');
    expect(hasRejectionWording(text)).toBe(true);
  });

  it.each([
    'Der Erstattungsbetrag beträgt 4.100,00 EUR.',
    'Der Erstattungsbetrag beträgt 10,00 EUR.',
    'Erstattungsbetrag: EUR 100',
    'Mit der Erstattung wird das Versicherungsverhältnis aufgelöst. Ansprüche aus den Zeiten bestehen nicht mehr.',
    'Gegen diesen Bescheid können Sie innerhalb eines Monats Widerspruch erheben.',
  ])('no refusal: %s', (text) => {
    expect(hasRejectionWording(text)).toBe(false);
    expect(classifyLetter(TITLE + text)).toBe('refund_decision');
  });

  it('a grant without a title that refuses a part is no plain rejection', () => {
    for (const grant of [
      'Ihrem Antrag vom 12.03.2026 wird entsprochen.',
      'Es werden Ihnen Beiträge in Höhe von 4.100,00 EUR erstattet.',
    ]) {
      expect(classifyLetter(grant)).toBe('other');
      expect(
        classifyLetter(`${grant} Der weitere Antrag wird abgelehnt.`)
      ).toBe('other');
    }
    expect(classifyLetter('Ihrem Antrag wird nicht entsprochen.')).toBe(
      'rejection'
    );
  });

  it('an award stays an award', () => {
    const text =
      'Erstattungsbescheid\nDer Erstattungsbetrag wird nicht verzinst.';
    expect(classifyLetter(text)).toBe('refund_decision');
    expect(hasRejectionWording(text)).toBe(false);
    expect(hasRejectionWording(SPECIMEN_LETTERS.refundDecision.text)).toBe(
      false
    );
  });
});

describe('matchLetter', () => {
  const m = (text: string, cs: LetterCandidate[]) =>
    matchLetter(text, extractLetterFields(text), cs);

  it('VSNR + name of exactly one case → matched', () => {
    const r = m('Versicherungsnummer 10 140388 S 501\nFrau Anita Sharma', [
      SHARMA,
      OKAFOR,
    ]);
    expect(r).toMatchObject({ claimId: 'c-sharma', method: 'vsnr_name' });
  });

  it('the firm AZ alone → queue with the case as a suggestion', () => {
    expect(m('Ihr Zeichen: 06160-26', [SHARMA, OKAFOR])).toEqual({
      claimId: null,
      method: null,
      reason: 'az_only',
      candidates: ['c-okafor'],
    });
  });

  it('AZ + name and AZ + VSNR → matched', () => {
    expect(
      m('Ihr Zeichen: 06160-26\nHerrn\nJoseph Okafor', [SHARMA, OKAFOR])
    ).toMatchObject({ claimId: 'c-okafor', method: 'az_name' });
    expect(
      m('Ihr Zeichen: 06160-26\nVSNR 45 020790 O 213', [SHARMA, OKAFOR])
    ).toMatchObject({ claimId: 'c-okafor', method: 'az_vsnr' });
  });

  it('finds a file number in the firm’s own format, never on its own', () => {
    const c = cand({ ...OKAFOR, lawFirmRef: '2026/0815-KC' });
    expect(
      m('Ihr Zeichen: 2026/0815-KC\nHerrn\nJoseph Okafor', [SHARMA, c])
    ).toMatchObject({ claimId: 'c-okafor', method: 'az_name' });
    expect(m('Ihr Zeichen: 2026/0815-KC', [SHARMA, c])).toMatchObject({
      claimId: null,
      reason: 'az_only',
    });
    // Not inside a longer number, and not when it is as short as a date.
    expect(m('Zeichen 2026/0815-KCX', [c]).reason).toBe('none');
    expect(
      m('Berlin, 12/2026', [cand({ ...OKAFOR, lawFirmRef: '12/2026' })]).reason
    ).toBe('none');
  });

  it('a longer own format around the usual one is no conflict', () => {
    const c = cand({ ...OKAFOR, lawFirmRef: '06160-26-KC' });
    expect(
      m('Ihr Zeichen: 06160-26-KC\nHerrn\nJoseph Okafor', [c])
    ).toMatchObject({ claimId: 'c-okafor', method: 'az_name' });
  });

  it('the birth name counts as the name, once', () => {
    const c = cand({ ...OKAFOR, lastName: 'Okafor', birthName: 'Adeyemi' });
    expect(
      m('Ihr Zeichen: 06160-26\nHerrn\nJoseph Adeyemi', [c])
    ).toMatchObject({ claimId: 'c-okafor', method: 'az_name' });
    expect(
      m('Sehr geehrter Herr Okafor, geb. Adeyemi, Joseph', [c]).claimId
    ).toBeNull();
  });

  it('someone else named on the letter → queue, even with AZ and VSNR', () => {
    expect(
      m('Herrn\nPeter Completely-Other\nIhr Zeichen: 06160-26', [OKAFOR])
    ).toEqual({
      claimId: null,
      method: null,
      reason: 'name_conflict',
      candidates: ['c-okafor'],
    });
    expect(
      m('Herrn\nPeter Other\nIhr Zeichen: 06160-26\nVSNR 45 020790 O 213', [
        OKAFOR,
      ]).reason
    ).toBe('name_conflict');
    // Same surname, another first name: a spouse or sibling.
    expect(
      m('Frau\nGrace Okafor\nIhr Zeichen: 06160-26', [OKAFOR]).reason
    ).toBe('name_conflict');
    // A title or a missing first name is no contradiction.
    expect(
      m('Herrn\nDr. Okafor\nIhr Zeichen: 06160-26', [OKAFOR]).claimId
    ).toBe('c-okafor');
  });

  it('another VSNR or another quoted file number contradicts the case', () => {
    expect(
      m('Herrn\nJoseph Okafor\nIhr Zeichen: 06160-26\nVSNR 11111111A111', [
        OKAFOR,
      ]).reason
    ).toBe('conflict');
    expect(
      m('Herrn\nJoseph Okafor\nIhr Zeichen: 09999-25\nVSNR 45020790O213', [
        OKAFOR,
      ]).reason
    ).toBe('conflict');
    // A phone extension only looks like a file number.
    expect(
      m('Telefon 0511 82912-34\nHerrn\nJoseph Okafor\nVSNR 45020790O213', [
        OKAFOR,
      ]).claimId
    ).toBe('c-okafor');
  });

  it('two cases of one person: the file number decides, else ambiguous', () => {
    const again = cand({ ...SHARMA, claimId: 'c-again', lawFirmRef: null });
    const text = 'Frau\nAnita Sharma\nVSNR 10 140388 S 501';
    expect(m(text, [SHARMA, again]).reason).toBe('ambiguous');
    expect(m(`${text}\nIhr Zeichen: 06152-26`, [SHARMA, again]).claimId).toBe(
      'c-sharma'
    );
  });

  it('a name alone never matches', () => {
    const r = m('Sehr geehrte Frau Anita Sharma,', [SHARMA, OKAFOR]);
    expect(r).toEqual({
      claimId: null,
      method: null,
      reason: 'name_only',
      candidates: ['c-sharma'],
    });
  });

  it('VSNR without the name → queue with the case as a suggestion', () => {
    const r = m('VSNR 45 020790 O 213', [SHARMA, OKAFOR]);
    expect(r).toMatchObject({
      claimId: null,
      reason: 'vsnr_without_name',
      candidates: ['c-okafor'],
    });
  });

  it('two cases with the same name → ambiguous', () => {
    const r = m('Frau Anita Sharma', [SHARMA, SHARMA_2]);
    expect(r.reason).toBe('ambiguous');
    expect(r.candidates.sort()).toEqual(['c-sharma', 'c-sharma-2']);
  });

  it('AZ and VSNR of different cases → conflict', () => {
    const r = m('Ihr Zeichen 06152-26\nVSNR 45020790O213 Joseph Okafor', [
      SHARMA,
      OKAFOR,
    ]);
    expect(r.reason).toBe('conflict');
    expect(r.claimId).toBeNull();
  });

  describe('numbers of a second case or person', () => {
    const NAMED = 'Frau\nAnita Sharma\n';
    const V_A = 'VSNR 10 140388 S 501';
    const V_B = 'VSNR 45 020790 O 213';
    it.each([
      ['AZ A + AZ B', `${NAMED}Ihr Zeichen: 06152-26, 06160-26`, 'ambiguous'],
      ['AZ A + AZ B, no name', 'Ihr Zeichen: 06152-26 / 06160-26', 'ambiguous'],
      [
        'AZ A, AZ B in the text',
        `${NAMED}Ihr Zeichen: 06152-26\nsiehe 06160-26`,
        'ambiguous',
      ],
      ['VSNR A + VSNR B', `${NAMED}${V_A}\n${V_B}`, 'ambiguous'],
      [
        'AZ + VSNR of A, VSNR of B',
        `${NAMED}Ihr Zeichen: 06152-26\n${V_A}\n${V_B}`,
        'ambiguous',
      ],
      [
        'VSNR A + unknown VSNR',
        `${NAMED}${V_A}\nVSNR 11 111111 A 111`,
        'conflict',
      ],
      [
        'AZ A + unknown AZ',
        `${NAMED}Ihr Zeichen: 06152-26, 09999-25\n${V_A}`,
        'conflict',
      ],
      [
        'AZ A + unknown AZ on the next line',
        `${NAMED}Ihr Zeichen:\n06152-26 / 09999-25`,
        'conflict',
      ],
    ])('%s → queue', (_, text, reason) => {
      expect(m(text, [SHARMA, OKAFOR])).toMatchObject({
        claimId: null,
        reason,
      });
    });
  });

  describe('someone else is addressed, the client is only mentioned', () => {
    const AZ = 'Ihr Zeichen: 06160-26';
    it.each([
      ['another client, c/o', `Frau\nAnita Sharma\nc/o Joseph Okafor\n${AZ}`],
      [
        'another client, c/o on one line',
        `Frau Anita Sharma, c/o Joseph Okafor\n${AZ}`,
      ],
      [
        'another client, both numbers fit',
        `Frau\nAnita Sharma\nc/o Joseph Okafor\n${AZ}\nVSNR 45 020790 O 213`,
      ],
      [
        'another client under a clerk label',
        `Ansprechpartner:\nFrau Anita Sharma\n${AZ}\nJoseph Okafor`,
      ],
      ['another client in the text', `${AZ}\nJoseph Okafor, Anita Sharma`],
      ['a stranger', `Frau\nMaria Weber\n${AZ}\nEhegatte: Joseph Okafor`],
      [
        'a stranger below a clerk line',
        `Auskunft erteilt: Frau Schneider\nFrau\nMaria Weber\n${AZ}\nEhegatte: Joseph Okafor`,
      ],
    ])('%s → queue', (_, text) => {
      expect(m(text, [OKAFOR, SHARMA])).toMatchObject({
        claimId: null,
        reason: 'name_conflict',
      });
    });

    it('a VSNR the case cannot confirm is no evidence for it', () => {
      const noVsnr = cand({ ...OKAFOR, vsnr: null });
      expect(
        m(
          `Frau\nMaria Weber\n${AZ}\nVSNR 11 111111 A 111\nEhegatte: Joseph Okafor`,
          [noVsnr]
        ).claimId
      ).toBeNull();
    });

    it('a clerk line, or both numbers, still lets the letter through', () => {
      for (const clerk of [
        'Es schreibt Ihnen:\nFrau Schneider',
        'Ansprechpartnerin\nFrau\nSchneider',
      ])
        expect(
          m(`${clerk}\nHerrn\nJoseph Okafor\n${AZ}`, [OKAFOR, SHARMA]).claimId
        ).toBe('c-okafor');
      expect(
        m(`Frau Schneider\n${AZ}\nVSNR 45 020790 O 213\nHerrn\nJoseph Okafor`, [
          OKAFOR,
          SHARMA,
        ]).claimId
      ).toBe('c-okafor');
    });

    const CLIENT = `Herrn\nJoseph Okafor\n${AZ}`;
    it.each([
      'Bearbeitet von\nFrau Schneider',
      'Ansprechpartner/in\nFrau Schneider',
      'Ansprechpartner(in):\nFrau Schneider',
      'Sachbearbeiter/-in\nFrau Schneider',
      '**Auskunft erteilt:**\nFrau Schneider',
      'Name: Frau Schneider\nTelefon: 030 1234',
      'Ansprechpartner/in\nName: Frau Erika Schneider',
      'Auskunft erteilt\nTelefon 030 1234\nFrau Schneider',
      'Bearbeitet von\nZimmer 12\nHerr Dr. Schneider',
      'Dezernat 5\nFrau Schneider',
      'Sachgebiet 12.3\nE-Mail: team@example.com\nFrau Schneider',
      'Team Ausland\nFrau Schneider',
    ])('clerk line: %s', (clerk) => {
      expect(m(`${clerk}\n${CLIENT}`, [OKAFOR, SHARMA]).claimId).toBe(
        'c-okafor'
      );
    });

    it.each([
      ['an address below a unit header', 'Dezernat 5\nFrau\nMaria Weber'],
      ['the same on one line', 'Dezernat 5\nFrau Maria Weber'],
      [
        'an address below the phone line',
        'Auskunft erteilt\nTelefon 030 1234\nFrau\nMaria Weber',
      ],
      [
        'two lines between label and name',
        'Auskunft erteilt\nTelefon 030 1234\nZimmer 12\nFrau Schneider',
      ],
      ['a name without a contact block', 'Name: Frau Weber'],
      ['another client as the clerk', 'Dezernat 5\nFrau Sharma'],
      ['another client, full label', 'Bearbeitet von\nFrau Anita Sharma'],
    ])('no clerk line: %s → queue', (_, top) => {
      expect(
        m(`${top}\n${AZ}\nEhegatte: Joseph Okafor`, [OKAFOR, SHARMA])
      ).toMatchObject({ claimId: null, reason: 'name_conflict' });
    });

    it('a second client of the same name does not hold the letter up', () => {
      expect(
        m('Frau\nAnita Sharma\nIhr Zeichen: 06152-26', [SHARMA, SHARMA_2])
          .claimId
      ).toBe('c-sharma');
    });
  });

  describe('the right person, written differently', () => {
    const AZ = 'Ihr Zeichen: 06170-26';
    const V = 'VSNR 45 020790 M 213';
    const one = (firstName: string, lastName: string, more = {}) =>
      cand({
        claimId: 'c',
        firstName,
        lastName,
        vsnr: '45020790M213',
        lawFirmRef: '06170-26',
        ...more,
      });
    it.each([
      [
        'clerk above the addressee',
        `Auskunft erteilt:\nFrau Schneider\n${AZ}\nHerrn\nPaul Meyer`,
        one('Paul', 'Meyer'),
      ],
      ['Muller for Müller', `Frau\nEva Muller\n${AZ}`, one('Eva', 'Müller')],
      ['Mueller for Müller', `Frau\nEva Mueller\n${AZ}`, one('Eva', 'Müller')],
      [
        'Lukasz for Łukasz',
        `Herrn\nLukasz Malek\n${AZ}`,
        one('Łukasz', 'Małek'),
      ],
      ['Soren for Søren', `Herrn\nSoren Moller\n${AZ}`, one('Søren', 'Møller')],
      [
        'former surname',
        `Frau\nEva Brandt\n${AZ}`,
        one('Eva', 'Meyer', { formerNames: 'Kruse, Brandt' }),
      ],
      [
        'one of two surnames, both numbers',
        `Frau\nMaria Garcia\n${AZ}\n${V}`,
        one('Maria', 'Garcia Lopez'),
      ],
      [
        'one misread letter, both numbers',
        `Herrn\nPaul Meycr\n${AZ}\n${V}`,
        one('Paul', 'Meyer'),
      ],
      [
        'survivor claim names the insured person',
        `Versicherter: Karl Weber\n${AZ}`,
        one('Eva', 'Lang', {
          insured: { firstName: 'Karl', lastName: 'Weber' },
        }),
      ],
    ])('%s → matched', (_, text, c) => {
      expect(m(text, [c])).toMatchObject({ claimId: 'c' });
    });

    it.each([
      [
        'a relative beside the full name',
        `Frau\nEva Meyer\n${AZ}\nPaul Meyer`,
        one('Paul', 'Meyer'),
        'name_conflict',
      ],
      [
        'a stranger with one number',
        `Frau\nEva Schneider\n${AZ}`,
        one('Paul', 'Meyer'),
        'name_conflict',
      ],
      [
        'a stranger with both numbers',
        `Frau\nEva Schneider\n${AZ}\n${V}`,
        one('Paul', 'Meyer'),
        'name_conflict',
      ],
      [
        'a misread name with one number',
        `Herrn\nPaul Meycr\n${AZ}`,
        one('Paul', 'Meyer'),
        'name_conflict',
      ],
      [
        'one of two surnames with one number',
        `Frau\nMaria Garcia\n${AZ}`,
        one('Maria', 'Garcia Lopez'),
        'az_only',
      ],
    ])('%s → queue', (_, text, c, reason) => {
      expect(m(text, [c])).toMatchObject({ claimId: null, reason });
    });
  });

  it('nothing → none; cases of other firms are never candidates', () => {
    expect(m('Sehr geehrte Damen und Herren', [SHARMA]).reason).toBe('none');
    expect(m('VSNR 10 140388 S 501 Anita Sharma', []).reason).toBe('none');
  });

  it('matches the specimen refund decision to its case', () => {
    const r = m(SPECIMEN_LETTERS.refundDecision.text, [SHARMA, OKAFOR]);
    expect(r.claimId).toBe('c-sharma');
  });
});
