import { describe, expect, it } from 'vitest';
import {
  matchGprCredit,
  NAME_RULE,
  nameFit,
  referencesIn,
  type GprCandidate,
} from './gpr-match';

const person = (firstName: string, lastName: string) => ({
  firstName,
  lastName,
});
const gpr = (
  claimId: string,
  firstName: string,
  lastName: string,
  more: Partial<GprCandidate> = {}
): GprCandidate => ({
  claimId,
  firstName,
  lastName,
  vsnr: null,
  lawFirmRef: null,
  gpr: true,
  blocked: null,
  awardCents: null,
  ...more,
});
const match = (reference: string, cases: GprCandidate[], amountEur = 1000) =>
  matchGprCredit(
    { reference, payer: 'DRV Bund', amountCents: Math.round(amountEur * 100) },
    cases
  );

describe('names in a payment text', () => {
  it.each([
    ['MICHAEL ANDERSON', 'Michael James', 'Anderson'],
    ['ANDERSON MICHAEL', 'Michael James', 'Anderson'],
    ['ANDERSON, MICHAEL JAMES', 'Michael James', 'Anderson'],
    ['MICHAEL JAMES ANDERSON', 'Michael James', 'Anderson'],
    ['ERSTATTUNG JOSE MUELLER SGB VI', 'José', 'Müller'],
    ['JOSE MULLER', 'José', 'Müller'],
    ['HANS PETER MEIER', 'Hans-Peter', 'Meier'],
    ['HANSPETER MEIER', 'Hans-Peter', 'Meier'],
    ['ANNA VANDERBERG', 'Anna', 'van der Berg'],
    ['VAN DER BERG ANNA', 'Anna', 'Van-der-Berg'],
    ['MARIA GARCIA-LOPEZ', 'Maria', 'Garcia Lopez'],
  ])('%s is %s %s', (text, first, last) => {
    expect(nameFit(text, person(first, last), true)).toBe('full');
  });

  it.each([
    // Another middle name, an initial, a missing or a further part.
    ['MICHAEL PAUL ANDERSON', 'Michael James', 'Anderson', 'unclear'],
    ['MICHAEL J ANDERSON', 'Michael James', 'Anderson', 'unclear'],
    ['M ANDERSON', 'Michael', 'Anderson', 'unclear'],
    ['MARIA GARCIA', 'Maria', 'Garcia Lopez', 'unclear'],
    ['MARIA GARCIA LOPEZ', 'Maria', 'Garcia', 'unclear'],
    ['HANS MEIER', 'Hans-Peter', 'Meier', 'unclear'],
    // The surname alone, a part of a word, somebody else.
    ['ANDERSON', 'Michael', 'Anderson', 'none'],
    ['MICHAELA ANDERSONS', 'Michael', 'Anderson', 'none'],
    ['PAUL ANDERSON', 'Michael', 'Anderson', 'none'],
    ['MICHAEL 123 ANDERSON', 'Michael', 'Anderson', 'unclear'],
    ['李 雷', '雷', '李', 'none'],
  ])('%s for %s %s: %s', (text, first, last, fit) => {
    expect(nameFit(text, person(first, last), true)).toBe(fit);
  });

  it('beside an Aktenzeichen, unknown words around the name do not matter', () => {
    expect(nameFit('XY MARIA GARCIA ABC', person('Maria', 'Garcia'))).toBe(
      'full'
    );
  });
});

describe('references in a payment text', () => {
  it.each([
    ['000000000000000000-06393-26 ANDERSON', [' 06393 26 ']],
    ['AZ: 06512-26', [' 06512 26 ']],
    ['Az.: 06512-26', [' 06512 26 ']],
    ['AZ 06512/26', [' 06512 26 ']],
    ['AZ: KP 7', []],
    ['AZ:KP-7', [' KP 7 ']],
    ['106393-26', []],
    ['Az. 12 345678 A 123', []],
    ['ERSTATTUNG 20.12.2026', []],
  ])('%s', (text, az) => {
    expect(referencesIn(text).az).toEqual(az);
  });
  it('reads a VSNR with and without spaces', () => {
    expect(referencesIn('VSNR12 345678 a 123 / 12345678B123').vsnrs).toEqual([
      '12345678A123',
      '12345678B123',
    ]);
  });
});

describe('which GPR case a credit belongs to', () => {
  const a = gpr('a', 'Michael James', 'Anderson', {
    lawFirmRef: '06393-26',
    vsnr: '12345678A123',
  });
  const b = gpr('b', 'Mei', 'Chen', {
    lawFirmRef: '06512-26',
    vsnr: '12345678B123',
  });

  it('books an Aktenzeichen with the full name', () => {
    for (const text of [
      '000000000000000000-06393-26 ANDERSON MICHAEL',
      'AZ: 06393-26 MICHAEL ANDERSON',
      'Az.: 06393-26 12 345678 A 123 MICHAEL J ANDERSON MICHAEL ANDERSON',
    ])
      expect(match(text, [a, b])).toMatchObject({
        claimId: 'a',
        reason: 'az+name',
        suggestions: [],
        evidence: { compared: [{ claimId: 'a', name: 'full' }] },
      });
  });

  it.each([
    ['no name', 'AZ: 06393-26', 'az_only', ['a']],
    ['somebody else', '06393-26 PAUL SMITH', 'az_only', ['a']],
    ['an initial', '06393-26 M ANDERSON', 'az_only', ['a']],
    [
      'the VSNR of nobody',
      '06393-26 MICHAEL ANDERSON 99 345678 Z 999',
      'conflict',
      ['a'],
    ],
    [
      'the VSNR of another case',
      '06393-26 MICHAEL ANDERSON 12345678B123',
      'conflict',
      ['a', 'b'],
    ],
    ['two cases', '06393-26 06512-26 MICHAEL ANDERSON', 'conflict', ['a', 'b']],
    [
      'a second, unknown one',
      '06393-26 07777-26 MICHAEL ANDERSON',
      'conflict',
      ['a'],
    ],
  ])('leaves an Aktenzeichen with %s to staff', (_, text, reason, ids) => {
    const m = match(text, [a, b]);
    expect(m.claimId).toBeNull();
    expect(m.reason).toBe(reason);
    expect(m.suggestions).toEqual(ids);
  });

  it('never falls back to the name when the reference is unknown', () => {
    const m = match('07777-26 MICHAEL ANDERSON', [
      { ...a, awardCents: 100000 },
    ]);
    expect(m).toMatchObject({ claimId: null, reason: 'az_unknown' });
  });

  it('leaves a closed or paid case to staff, also with every evidence', () => {
    const closed = { ...a, blocked: 'The case is closed.', awardCents: 100000 };
    expect(match('06393-26 MICHAEL ANDERSON', [closed])).toMatchObject({
      claimId: null,
      reason: 'case_not_open',
      suggestions: ['a'],
    });
    expect(match('MICHAEL ANDERSON', [closed])).toMatchObject({
      claimId: null,
      reason: 'case_not_open',
    });
  });

  it('books a VSNR with the full name, as before', () => {
    for (const text of [
      '12345678A123 MICHAEL ANDERSON',
      'ERSTATTUNG VSNR 12 345678 A 123 ANDERSON MICHAEL',
    ])
      expect(match(text, [a, b])).toMatchObject({
        claimId: 'a',
        reason: 'vsnr+name',
      });
    for (const [text, reason] of [
      ['12345678A123 MICHAEL ANDERSON AZ UNLESERLICH', 'ref_unclear'],
      ['12345678A123 MICHAEL ANDERSON 6393-26', 'ref_unclear'],
      ['12345678A123 99345678Z999 MICHAEL ANDERSON', 'conflict'],
      ['12345678A123 MICHAEL ANDERSON FUER MEI CHEN', 'conflict'],
      ['12345678A123 MEI CHEN', 'vsnr_only'],
      ['12345678A123 MICHAEL PAUL ANDERSON', 'vsnr_only'],
    ])
      expect(match(text, [a, b])).toMatchObject({ claimId: null, reason });
    expect(
      match('12345678A123 MICHAEL ANDERSON', [{ ...a, blocked: 'closed' }])
    ).toMatchObject({ claimId: null, reason: 'case_not_open' });
  });

  it('only suggests with a VSNR alone or a surname, whatever the amount', () => {
    const ready = { ...a, awardCents: 100000 };
    for (const text of ['12 345678 A 123', '12345678A123 ANDERSON'])
      expect(match(text, [ready, b])).toMatchObject({
        claimId: null,
        reason: 'vsnr_only',
        suggestions: ['a'],
      });
    expect(match('99345678Z999 MICHAEL ANDERSON', [ready])).toMatchObject({
      claimId: null,
      reason: 'vsnr_unknown',
    });
  });

  it('books a name with the verified amount to the cent', () => {
    const ready = { ...a, awardCents: 1845632 };
    expect(match('ANDERSON MICHAEL', [ready, b], 18456.32)).toMatchObject({
      claimId: 'a',
      reason: 'name+amount',
    });
    expect(match('ANDERSON MICHAEL', [ready, b], 18456.33)).toMatchObject({
      claimId: null,
      reason: 'name_other_amount',
      suggestions: ['a'],
    });
    expect(match('ANDERSON MICHAEL', [a, b], 18456.32)).toMatchObject({
      claimId: null,
      reason: 'name_no_decision',
      suggestions: ['a'],
    });
  });

  it.each([
    '6393-26',
    '6512-26',
    '06999 26',
    '06999-2026',
    '006999-26',
    '0699926',
    '06999\u201326',
    'UNSER ZEICHEN 6999.26',
    'IHR ZEICHEN UNLESERLICH',
    'UNS. ZEICHEN',
    'RV NR',
    'AZ:',
    'VSNR',
    'AZ KP 7',
    '99-010190-A-500',
    '99.010190.A.500',
    '12010190A50',
    'EREF 4711',
    '§ 210 SGB VI 7001',
  ])('never books %s on name and amount', (ref) => {
    const ready = { ...a, awardCents: 100000 };
    for (const text of [
      `${ref} MICHAEL ANDERSON`,
      `ERSTATTUNG MICHAEL ANDERSON ${ref}`,
    ]) {
      const m = match(text, [ready, b]);
      expect(m.claimId).toBeNull();
      expect([
        'ref_unclear',
        'az_unknown',
        'vsnr_unknown',
        'name_only',
      ]).toContain(m.reason);
    }
  });

  it.each([
    '01.12.2026',
    '1.12.26',
    '2026-12-01',
    '2026',
    '§ 210',
    '§ 210 ABS. 1',
    '1.000,00 EUR',
    'EUR 1.000,00',
  ])('%s beside the name is more than the name', (text) => {
    const ready = { ...a, awardCents: 100000 };
    expect(match(`MICHAEL ANDERSON ${text}`, [ready, b])).toMatchObject({
      claimId: null,
      reason: 'ref_unclear',
      suggestions: ['a'],
    });
  });

  it.each([
    ['ANDERSON MICHAEL', 'Michael James', 'Anderson'],
    ['Anderson, Michael', 'Michael James', 'Anderson'],
    ['MICHAEL JAMES ANDERSON', 'Michael James', 'Anderson'],
    ['MICHAEL ANDERSON / MICHAEL ANDERSON', 'Michael', 'Anderson'],
    ['Müller, José', 'José', 'Müller'],
    ['MUELLER JOSE', 'José', 'Müller'],
    ['MULLER JOSE', 'José', 'Müller'],
    ['VANDERBERG HANSPETER', 'Hans-Peter', 'van der Berg'],
    ['MARIA GARCIA-LOPEZ', 'Maria', 'Garcia Lopez'],
  ])('%s alone books %s %s with the verified amount', (text, first, last) => {
    const c = gpr('c', first, last, { awardCents: 100000 });
    expect(match(text, [c, b])).toMatchObject({
      claimId: 'c',
      reason: 'name+amount',
    });
    expect(match(text, [c, b], 1000.01).claimId).toBeNull();
    expect(match(text, [{ ...c, awardCents: null }, b]).claimId).toBeNull();
  });

  it.each([
    [
      'another middle name',
      'MICHAEL PAUL ANDERSON',
      'Michael James',
      'Anderson',
    ],
    ['an initial for the first name', 'M ANDERSON', 'Michael', 'Anderson'],
    ['a further initial', 'MICHAEL J ANDERSON', 'Michael James', 'Anderson'],
    ['an initial on file', 'M ANDERSON', 'M', 'Anderson'],
    ['a part of the surname', 'MICHAEL ANDERS', 'Michael', 'Anderson'],
    ['a longer surname', 'MICHAEL ANDERSONS', 'Michael', 'Anderson'],
    ['a longer first name', 'MICHAELA ANDERSON', 'Michael', 'Anderson'],
    ['the surname alone', 'ANDERSON', 'Michael', 'Anderson'],
    ['the first name alone', 'MICHAEL', 'Michael', 'Anderson'],
    ['the shorter surname on file', 'MARIA GARCIA LOPEZ', 'Maria', 'Garcia'],
    [
      'the shorter surname in the text',
      'MARIA GARCIA',
      'Maria',
      'Garcia Lopez',
    ],
    ['a second person', 'MICHAEL ANDERSON MEI CHEN', 'Michael', 'Anderson'],
    ['another script', 'MICHAEL ANDERSON Иван', 'Michael', 'Anderson'],
    ['an unreadable sign', 'MICHAEL ANDERSON \uFFFD', 'Michael', 'Anderson'],
    ['question marks', 'MICHAEL ANDERSON ??', 'Michael', 'Anderson'],
  ])('%s goes to a person', (_what, text, first, last) => {
    const c = gpr('c', first, last, { awardCents: 100000 });
    expect(match(text, [c, b]).claimId).toBeNull();
  });

  it('never picks the shorter of two compound surnames', () => {
    const short = gpr('s', 'Maria', 'Garcia', { awardCents: 100000 });
    const long = gpr('l', 'Maria', 'Garcia Lopez', { awardCents: 200000 });
    for (const text of ['MARIA GARCIA LOPEZ', 'GARCIA LOPEZ MARIA'])
      expect(match(text, [short, long]).claimId).toBeNull();
    expect(match('MARIA GARCIA', [short, long]).claimId).toBeNull();
  });

  it.each([
    'RENTE ERSTATTUNG MICHAEL ANDERSON',
    'MICHAEL ANDERSON BESCHEID VOM 01.12.2026',
    'BEITRAGSERSTATTUNG 2026 ANDERSON MICHAEL',
    'MICHAEL ANDERSON X',
  ])('%s: words without a number are a reference nobody knows', (text) => {
    const ready = { ...a, awardCents: 100000 };
    const m = match(text, [ready, b]);
    expect(m.claimId).toBeNull();
    expect(m.suggestions).toEqual(['a']);
  });

  it('books nothing on name and amount when the rule is switched off', () => {
    const ready = { ...a, awardCents: 100000 };
    expect(NAME_RULE.nameAloneIsNoReference).toBe(true);
    NAME_RULE.nameAloneIsNoReference = false;
    try {
      expect(match('MICHAEL ANDERSON', [ready, b])).toMatchObject({
        claimId: null,
        reason: 'ref_unclear',
        suggestions: ['a'],
      });
    } finally {
      NAME_RULE.nameAloneIsNoReference = true;
    }
  });

  it.each(['', '  ', '-', '. / -'])('"%s" names nobody', (empty) => {
    expect(match(empty, [{ ...a, awardCents: 100000 }, b])).toMatchObject({
      claimId: null,
      reason: 'none',
    });
  });

  it('reads an Aktenzeichen with a long dash and a VSNR with dashes', () => {
    expect(match('06393\u201326 MICHAEL ANDERSON', [a, b]).claimId).toBe('a');
    expect(match('12-345678-A-123', [a, b])).toMatchObject({
      claimId: null,
      reason: 'vsnr_only',
      suggestions: ['a'],
    });
  });

  it.each([
    ['ANDERSON MICHAEL PAUL', 'az_only'],
    ['MICHAEL PAUL ANDERSON', 'az_only'],
    ['PAUL MICHAEL ANDERSON', 'az_only'],
    ['MICHAEL ANDERSON SMITH', 'az_only'],
    ['PAUL ANDERSON', 'az_only'],
    ['MICHAEL ANDERSON 6512-26', 'ref_unclear'],
    ['MICHAEL ANDERSON 12 345678 A 12', 'ref_unclear'],
    ['MICHAEL ANDERSON FUER MEI CHEN', 'conflict'],
  ])('an Aktenzeichen with %s goes to staff', (text, reason) => {
    expect(match(`AZ 06393-26 ${text}`, [a, b])).toMatchObject({
      claimId: null,
      reason,
    });
  });

  it('a missing middle name or a namesake does not stop an Aktenzeichen', () => {
    const namesake = gpr('n', 'Michael Paul', 'Anderson');
    for (const text of ['MICHAEL ANDERSON', 'ANDERSON MICHAEL JAMES'])
      expect(match(`AZ 06393-26 ${text}`, [a, namesake])).toMatchObject({
        claimId: 'a',
        reason: 'az+name',
      });
  });

  it('tells namesakes apart by the amount once all are decided', () => {
    const one = gpr('1', 'Mei', 'Chen', { awardCents: 1845632 });
    const two = gpr('2', 'Mei', 'Chen', { awardCents: 1287419 });
    const credit = (cases: GprCandidate[]) =>
      match('MEI CHEN', cases, 18456.32);
    expect(credit([one, two]).claimId).toBe('1');
    expect(credit([one, { ...two, awardCents: null }])).toMatchObject({
      claimId: null,
      reason: 'name_no_decision',
      suggestions: ['1', '2'],
    });
    expect(credit([one, { ...two, awardCents: 1845632 }])).toMatchObject({
      claimId: null,
      reason: 'ambiguous',
    });
    // Somebody whose compound name the text may shorten counts too.
    expect(
      credit([one, gpr('3', 'Mei', 'Chen Li', { awardCents: 5 })])
    ).toMatchObject({ claimId: null, reason: 'ambiguous' });
    // So does a closed case, and one of another service.
    expect(credit([one, { ...two, blocked: 'closed' }]).claimId).toBeNull();
    expect(credit([one, { ...two, gpr: false }]).claimId).toBeNull();
  });

  it('leaves other services to their own rules', () => {
    const company = { ...b, gpr: false };
    expect(match('12345678B123', [a, company])).toMatchObject({
      claimId: 'b',
      reason: 'vsnr',
      evidence: null,
    });
    expect(match('AZ 06512-26', [a, company])).toMatchObject({
      claimId: 'b',
      reason: 'az',
    });
  });

  it('a short Aktenzeichen counts only with the name', () => {
    const short = gpr('s', 'Mei', 'Chen', { lawFirmRef: '10704' });
    expect(match('AZ 10704 MEI CHEN', [short])).toMatchObject({
      claimId: 's',
      reason: 'az+name',
    });
    expect(match('AZ 10704', [short])).toMatchObject({
      claimId: null,
      reason: 'az_only',
      suggestions: ['s'],
    });
    expect(match('10704 BERLIN', [short])).toMatchObject({
      claimId: null,
      reason: 'az_only',
    });
  });
});
