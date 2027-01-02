/**
 * The questionnaire against the official V0800: every question of sections
 * 1 to 13 has an answer for staff, under its number and in its words; asked
 * only where it applies.
 */

import { describe, expect, it } from 'vitest';
import { maybeRaisedInEu, settledBy } from './conditions';
import {
  applyChange,
  cleanSection,
  emptyAnswers,
  impossibleDates,
  problemsOf,
  sectionsOf,
  visible,
  type Answers,
  type Values,
} from './engine';
import { formsOf, germanText, toReview, type Applicant } from './forms';
import { OFFICIAL_V0800 } from './official-v0800';
import {
  KNOWN_FIELDS,
  SECTIONS,
  type Field,
  type SectionKind,
} from './questions';
import { branchesOf } from './supplements';

const TODAY = '2027-01-10';
const APPLICANT: Applicant = {
  ...(Object.fromEntries(KNOWN_FIELDS.map(([k]) => [k, null])) as Applicant),
  lastName: 'Specimen',
  firstName: 'Asha',
  dateOfBirth: '1980-03-12',
  nationality: 'IN',
  currentCountry: 'IN',
};
const answers = (
  sections: Record<string, Values>,
  relation = 'biological'
): Answers => ({
  ...emptyAnswers(),
  children: ['c1'],
  sections: {
    applicant: { role: 'mother' },
    'child:c1': { firstName: 'Kim', lastName: 'Specimen', relation },
    ...sections,
  },
});
const v0800 = (a: Answers, applicant = APPLICANT) => formsOf(a, applicant)[0];
const german = (a: Answers, key: string) => {
  const e = v0800(a).entries.find((x) => x.key === key);
  return e && `${e.de}: ${e.valueDe}`;
};
const sectionOf = (a: Answers, kind: SectionKind) =>
  sectionsOf(a).find((s) => s.kind === kind);
const asked = (a: Answers, kind: SectionKind): string[] =>
  visible(sectionOf(a, kind)?.fields ?? [], a.sections[kind] ?? {}).map(
    (f) => f.key
  );

/** Every number printed in sections 1 to 13 of the form. */
const PRINTED = (
  '1 2 3.1 4.1 4.2 4.3 5.1 5.2 5.3 6.1 6.2 6.2.1 6.3 7.1 8.1 8.1.1 9.1 9.2 ' +
  '10.1 10.2 10.3 10.4 10.5 11.1 11.2 11.3 12.1 13.1 13.2'
).split(' ');

describe('the official questions', () => {
  it('are all there, or named with the reason', () => {
    expect([...new Set(OFFICIAL_V0800.map((q) => q.nr))]).toEqual(PRINTED);
    for (const q of OFFICIAL_V0800)
      expect(q.from.length > 0, `${q.nr} ${q.asks}`).toBe(!q.notAsked);
  });

  const MADE = ['made.care.statement', 'made.resettler.refused'];
  const find = (path: string): { field: Field; nr?: string } | undefined => {
    const [kind, key, inner] = path.split('.');
    const field = SECTIONS[kind as SectionKind]?.fields.find(
      (f) => f.key === key
    );
    if (!inner) return field && { field, nr: field.nr };
    const row = field?.fields?.find((f) => f.key === inner);
    return row && { field: row, nr: row.nr ?? field!.nr };
  };

  it.each(OFFICIAL_V0800.flatMap((q) => q.from.map((f) => [q.nr, f])))(
    '%s: %s is asked under that number',
    (nr, path) => {
      if (path.startsWith('claim.'))
        return expect(KNOWN_FIELDS.map(([k]) => `claim.${k}`)).toContain(path);
      if (path.startsWith('made.')) return expect(MADE).toContain(path);
      const found = find(path);
      expect(found, path).toBeDefined();
      expect(found!.nr ?? path.split('.')[0]).toBe(
        nr === '1' ? 'applicant' : nr === '2' ? 'child' : nr
      );
      expect(found!.field.extra, path).toBeUndefined();
    }
  );

  it('name every numbered question of ours', () => {
    const named = OFFICIAL_V0800.flatMap((q) => q.from);
    for (const [kind, s] of Object.entries(SECTIONS))
      for (const f of s.fields)
        if (f.nr)
          expect(
            named.some((n) => `${n}.`.startsWith(`${kind}.${f.key}.`)),
            `${kind}.${f.key}`
          ).toBe(true);
  });

  it('can be answered with "I don’t know" where a form question is yes or no', () => {
    for (const s of Object.values(SECTIONS))
      for (const f of s.fields)
        if (f.nr && f.options?.some((x) => x.value === 'no'))
          if (!['canSign', 'needed'].includes(f.key))
            expect(
              f.options.map((x) => x.value),
              f.key
            ).toContain('unknown');
  });
});

describe('what staff copy', () => {
  it('has the official number, question and answer', () => {
    const a = answers({
      residence: { east: 'no', periods: [{ from: '2010', country: 'DE' }] },
      provision: {
        other: 'yes',
        schemes: [{ kind: 'profession', work: 'Arzt', provider: 'Kammer' }],
        drawn: 'unknown',
      },
      support: { needed: 'yes', form: 'large_print' },
    });
    expect(german(a, 'residence.east')).toBe(
      '3.1 Hatten Sie während der in Ziffer 2 angegebenen Erziehungszeiten Ihren Wohnsitz im Beitrittsgebiet?: nein'
    );
    expect(german(a, 'provision.schemes.1.kind')).toBe(
      'Art (1): berufsständische Versorgung'
    );
    // "I don't know" is never a no.
    expect(german(a, 'provision.drawn')).toMatch(/^4\.2 .*: nicht bekannt$/);
    expect(german(a, 'support.form')).toBe('13.2 und zwar: als Großdruck');
    const lines = germanText(v0800(a)).split('\n');
    expect(lines).toContain('4.1 Art und Dauer dieser Zeiten');
    // Our own questions stand apart from the official ones.
    expect(lines).toContain(
      '3 Angaben zum Wohnsitz im Beitrittsgebiet während der Erziehungszeiten (ergänzende Angaben ohne Ziffer): Aufenthaltszeiten in allen Staaten'
    );
  });

  it.each([
    ['no', 'nein', 'nein'],
    ['recognised', 'ja', undefined],
    ['refused', 'nein', 'ja'],
    ['unknown', 'nicht bekannt', 'nicht bekannt'],
  ])('8.1 and 8.1.1 from one answer: %s', (status, first, second) => {
    const a = answers({ resettler: { status } });
    const end = (key: string) => german(a, key)?.split('?: ')[1];
    expect(end('resettler.status')).toBe(first);
    expect(end('resettler.refused')).toBe(second);
    expect(german(a, 'resettler.status')).toMatch(/^8\.1 /);
    if (second) expect(german(a, 'resettler.refused')).toMatch(/^8\.1\.1 /);
  });

  it.each([
    ['joint', 'no', 'ohne Unterbrechung gemeinsam'],
    ['sole', 'no', 'ohne Unterbrechung allein'],
    ['joint', 'yes', 'mit Unterbrechung'],
    ['mixed', 'yes', 'mit Unterbrechung'],
    ['mixed', 'no', 'teilweise allein und teilweise gemeinsam'],
    ['joint', 'unknown', 'nicht bekannt'],
    ['unknown', 'no', 'nicht bekannt'],
  ])('11.1 from %s, interrupted %s', (arrangement, interrupted, said) => {
    const a = answers({ care: { arrangement, interrupted } });
    expect(german(a, 'care.statement')).toMatch(/^11\.1 Wurden/);
    expect(german(a, 'care.statement')).toContain(said);
  });

  it('11.3 comes before 12, and only where the form wants it', () => {
    const carers = { known: 'yes', name: 'Lee Specimen', declared: 'no' };
    const a = answers({
      care: { arrangement: 'joint', interrupted: 'no', otherPrimary: 'no' },
      confirmation: { canSign: 'no', reason: 'deceased' },
      carers,
    });
    const keys = v0800(a).entries.map((e) => e.key);
    expect(german(a, 'carers.name')).toBe('11.3 Name, Vorname: Lee Specimen');
    expect(german(a, 'confirmation.reason')).toBe(
      '11.3 Bestätigung des Elternteils, der den Antrag nicht stellt: Der andere Elternteil ist verstorben.'
    );
    expect(keys.indexOf('carers.name')).toBeLessThan(
      keys.indexOf('carers.declared')
    );
    a.sections.care = { arrangement: 'joint', interrupted: 'yes' };
    expect(german(a, 'carers.name')).toBe('Name, Vorname: Lee Specimen');
  });

  it('a V0805 carries no number of the V0800', () => {
    const a = answers({ applicant: { role: 'father' } });
    a.sections.carers = { known: 'yes', name: 'Lee Specimen' };
    a.sections['supplement:c1'] = { householdFrom: '2010' };
    const [, form] = formsOf(a, { ...APPLICANT, sex: 'male' });
    expect(form.entries.map((e) => e.key)).toContain('carers.name');
    for (const e of form.entries) {
      expect(e.de).not.toMatch(/^\d/);
      expect(e.sectionDe).not.toMatch(/^\d/);
    }
    expect(form.entries.map((e) => e.key)).not.toContain('applicant.sex');
  });

  it('names the papers the form asks for', () => {
    const a = answers({
      refugee: { recognised: 'yes' },
      resettler: { status: 'refused' },
      nationality: { then: 'german', permit: 'yes' },
    });
    const notes = toReview(a).filter((r) => r.includes('the form asks for'));
    expect(notes.map((n) => n.split(':')[0])).toEqual(['§ 7.1', '§ 8.1.1']);
  });
});

describe('asked only where it applies', () => {
  it('not what the claim holds', () => {
    const keys = (claim: Partial<Applicant>) => [...settledBy(claim)].sort();
    expect(keys({})).toEqual([]);
    expect(keys({ sex: 'female' })).toEqual(['sex']);
    expect(keys({ dateOfBirth: '1990-05-18' })).toEqual([]);
    expect(keys({ dateOfBirth: '1990-05-19' })).toEqual(['residence1990']);
    expect(keys({ currentCountry: 'India', germanCity: 'Kiel' })).toEqual([
      'lastGermanTown',
    ]);
    expect(keys({ currentCountry: 'Germany' })).toEqual([
      'lastGermanState',
      'lastGermanTown',
    ]);
  });

  it('a settled question is neither asked, saved nor put on the form twice', () => {
    const settled = settledBy({ sex: 'female' });
    const a = applyChange(
      answers({}),
      { section: 'applicant', values: { role: 'mother', sex: 'male' } },
      '',
      settled
    );
    expect(a.sections.applicant).not.toHaveProperty('sex');
    const of = (applicant: Applicant, sections = {}) =>
      v0800(answers(sections), applicant).entries.filter(
        (e) => e.key === 'applicant.sex'
      );
    const old = { applicant: { role: 'mother', sex: 'male' } };
    expect(
      of({ ...APPLICANT, sex: 'female' }, old).map((e) => e.valueDe)
    ).toEqual(['weiblich']);
    expect(of(APPLICANT, old).map((e) => e.valueDe)).toEqual(['männlich']);
  });

  it('5.3 only for farming', () => {
    const row = SECTIONS.income.fields.find((f) => f.key === 'activities')!;
    const keys = (kind: string, farmFund = '') =>
      visible(row.fields!, { kind, farmFund }).map((f) => f.key);
    expect(keys('self_employed')).not.toContain('farmFund');
    expect(keys('family_business', 'yes')).not.toContain('farmFrom');
    expect(keys('farming')).toContain('farmFund');
    expect(keys('family_farm', 'yes')).toContain('farmFrom');
  });

  it('6.2 to 6.3 only after care abroad; 6.3 only in or near the EU', () => {
    const none = answers({ abroad: { abroad: 'no' } });
    expect(sectionOf(none, 'work')).toBeUndefined();
    const at = (country: string) =>
      asked(
        answers({ abroad: { abroad: 'yes', periods: [{ country }] } }),
        'insurance'
      );
    expect(at('India')).toEqual(['foreign']);
    expect(at('France')).toEqual(['eu', 'foreign']);
    expect(at('Switzerland')).toContain('eu');
    // Not sure which country it is, or where it was: asked.
    expect(at('Atlantis')).toContain('eu');
    expect(
      asked(answers({ abroad: { abroad: 'unknown' } }), 'insurance')
    ).toContain('eu');
    expect(maybeRaisedInEu(['IN', 'FR'])).toBe(true);
  });

  it('6.2.1 whatever the answer to 6.2 is', () => {
    for (const contributions of ['no', 'yes', 'unknown'])
      expect(
        asked(
          answers({ abroad: { abroad: 'yes' }, work: { contributions } }),
          'work'
        )
      ).toContain('germanEmployer');
  });

  it('9.2 not for Germans', () => {
    const keys = (then: string) =>
      asked(answers({ nationality: { then, permit: 'yes' } }), 'nationality');
    expect(keys('german')).toEqual(['then']);
    // Perhaps a foreigner for a part of the time.
    expect(keys('naturalised')).toContain('permit');
    expect(keys('not_in_germany')).toEqual(['then']);
    expect(keys('other')).toEqual(
      expect.arrayContaining(['otherThen', 'permit', 'permits'])
    );
    expect(keys('unknown')).toContain('permit');
  });

  it('section 11 not where every child is a stepchild or foster child', () => {
    const b = (...relations: string[]) =>
      branchesOf({
        role: 'mother',
        arrangement: 'mixed',
        interrupted: 'yes',
        children: relations.map((relation, i) => ({ key: `c${i}`, relation })),
      });
    expect(b('step', 'foster')).toMatchObject({ asks11: false, asks12: true });
    // Answers from before count no more.
    expect(b('foster').supplements[0].reasons).toEqual(['step_or_foster']);
    expect(b('foster', 'adopted').asks11).toBe(true);
    expect(branchesOf({ role: 'mother', children: [] }).asks11).toBe(true);
  });

  it('11.2 "partly", "mostly" and the old "yes" lead to a V0805 for every child', () => {
    for (const otherPrimary of ['partly', 'mostly', 'yes']) {
      const a = answers({
        care: { arrangement: 'joint', interrupted: 'no', otherPrimary },
      });
      expect(formsOf(a, APPLICANT).map((f) => f.formKey)).toEqual([
        'v0800',
        'v0805:c1',
      ]);
      expect(sectionOf(a, 'confirmation')).toBeUndefined();
      expect(sectionOf(a, 'carers')).toBeDefined();
    }
  });
});

describe('what a person has to look at', () => {
  const breaks = (a: Answers) =>
    toReview(a).filter((r) => r.startsWith('§ 11.1: the client says'));
  const care = { arrangement: 'joint', interrupted: 'no', otherPrimary: 'no' };

  it('no break, but care abroad', () => {
    const a = answers({ care, abroad: { abroad: 'yes' } });
    expect(breaks(a)).toHaveLength(1);
    expect(breaks(a)[0]).toContain('§ 6.1');
    // Named, never decided.
    expect(formsOf(a, APPLICANT)).toHaveLength(1);
    a.sections.abroad = { abroad: 'no' };
    expect(breaks(a)).toEqual([]);
    a.sections.abroad = { abroad: 'yes' };
    a.sections.care = { ...care, interrupted: 'yes' };
    expect(breaks(a)).toEqual([]);
    a.sections.care = care;
    a.sections.applicant = { role: 'father' };
    expect(breaks(a)).toEqual([]);
  });

  it('no break, but more than one period for a child', () => {
    const a = answers({ care });
    const raised = [{ from: '2010' }, { from: '2014' }];
    Object.assign(a.sections['child:c1'], { sinceBirth: 'no', raised });
    expect(breaks(a)).toHaveLength(1);
    expect(breaks(a)[0]).toContain('Kim');
    // Not asked any more: an old list does not count.
    a.sections['child:c1'].sinceBirth = 'yes';
    expect(breaks(a)).toEqual([]);
  });

  it('an end that is not known is not "has not ended"', () => {
    const a = (to: string) =>
      answers({
        residence: { east: 'yes', eastPeriods: [{ from: '2008', to }] },
        income: {
          selfEmployed: 'yes',
          activities: [
            { kind: 'farming', farmFund: 'yes', farmFrom: '2008', farmTo: to },
          ],
        },
      });
    for (const [kind, key] of [
      ['residence', 'residence.eastPeriods.1.to'],
      ['income', 'income.activities.1.farmTo'],
    ] as const) {
      const s = sectionOf(a('unknown'), kind)!;
      const stored = a('unknown').sections[kind];
      expect(cleanSection(s, stored)).toMatchObject(stored);
      expect(impossibleDates(s, a('unknown'), TODAY)).toEqual([]);
      expect(german(a('unknown'), key)).toMatch(/: nicht bekannt$/);
      expect(german(a(''), key)).toBeUndefined();
    }
    const notes = (to: string) =>
      toReview(a(to)).filter((r) => r.startsWith('Not known'));
    expect(notes('unknown')).toHaveLength(2);
    expect(notes('')).toEqual([]);
  });

  it('7.1: "ja" only for the three groups of the form', () => {
    const at = (recognised: string) =>
      answers({ refugee: { recognised, otherStatus: 'Convention refugee' } });
    expect(german(at('yes'), 'refugee.recognised')).toMatch(/: ja$/);
    expect(toReview(at('yes')).join()).not.toContain('Convention');
    expect(asked(at('other'), 'refugee')).toContain('otherStatus');
    expect(germanText(v0800(at('other')))).not.toMatch(/^7\.1 /m);
    expect(toReview(at('other'))).toContain(
      '§ 7.1: no box is proposed, the client names another refugee status: “Convention refugee”'
    );
  });

  it('9.2 after a naturalisation: no box for who was always German', () => {
    const at = (permit: string) =>
      answers({ nationality: { then: 'naturalised', permit } });
    expect(german(at('yes'), 'nationality.permit')).toMatch(
      /^9\.2 .*: wurden erteilt$/
    );
    expect(germanText(v0800(at('was_german')))).not.toMatch(/^9\.2 /m);
  });
});

it('6.3 is kept while it is not asked', () => {
  const euPeriods = [{ from: '2012', to: '', country: 'France' }];
  const at = (a: Answers, country: string): Answers => ({
    ...a,
    sections: {
      ...a.sections,
      abroad: { abroad: 'yes', periods: [{ country }] },
    },
  });
  const first = at(
    answers({ insurance: { eu: 'yes', euPeriods, foreign: 'no' } }),
    'France'
  );
  const other = applyChange(
    at(first, 'India'),
    { section: 'insurance', values: { foreign: 'unknown', eu: 'no' } },
    ''
  );
  expect(germanText(v0800(other))).not.toMatch(/^6\.3 /m);
  expect(toReview(other).join()).not.toContain('6.3: Before');
  expect(other.sections.insurance).toMatchObject({ foreign: 'unknown' });
  const back = at(other, 'France');
  expect(back.sections.insurance).toMatchObject({ eu: 'yes', euPeriods });
  expect(german(back, 'insurance.eu')).toMatch(/: ja$/);
});

describe('answers from before the official form was here', () => {
  const old = answers({
    applicant: { role: 'mother', movedToGermany: '2005', leftGermany: '2004' },
    income: { pension: 'yes', pensions: [{ provider: 'X' }] },
    insurance: { special: 'yes', specialDetails: 'Beamter' },
    nationality: { then: 'other', otherThen: 'X', permit: 'no' },
    service: {
      forces: 'yes',
      forcesDetails: 'US Army',
      secondment: 'no',
      international: 'yes',
    },
    support: { needed: 'yes', details: 'Large print' },
  });

  it('an old key is ignored', () => {
    expect(germanText(v0800(old))).not.toMatch(/Beamter|US Army|Large print/);
    expect(() =>
      sectionsOf(old).map((s) => problemsOf(s, old, TODAY))
    ).not.toThrow();
  });

  it('is not read as the answer to another question', () => {
    const open = problemsOf(sectionOf(old, 'service')!, old, TODAY);
    expect(open.map((p) => p.field)).toEqual([
      'internationalOrg',
      'foreignForces',
      'foreignMission',
      'sentToGermany',
      'exemption',
    ]);
    expect(germanText(v0800(old))).not.toMatch(/^10\./m);
    const a = answers({ nationality: { then: 'other', changed: 'yes' } });
    expect(
      problemsOf(sectionOf(a, 'nationality')!, a, TODAY).map((p) => p.field)
    ).toContain('citizenshipChanged');
  });

  it('11.2 "yes" to "at any time": V0805, no box, a note, asked again', () => {
    const a = answers({
      care: { arrangement: 'joint', interrupted: 'no', otherPrimary: 'yes' },
    });
    expect(formsOf(a, APPLICANT)).toHaveLength(2);
    expect(germanText(v0800(a))).not.toMatch(/^11\.2 /m);
    expect(toReview(a).join()).toContain('§ 11.2: no box is proposed');
    expect(
      problemsOf(sectionOf(a, 'care')!, a, TODAY).map((p) => p.field)
    ).toEqual(['otherPrimary']);
    a.sections.care.otherPrimary = 'mostly';
    expect(german(a, 'care.otherPrimary')).toMatch(/^11\.2 .*: ja$/);
    expect(toReview(a).join()).not.toContain('§ 11.2');
  });

  it('an old choice stays readable, can be kept, and is asked again', () => {
    expect(german(old, 'nationality.permit')).toMatch(/: nein$/);
    const s = sectionOf(old, 'nationality')!;
    expect(cleanSection(s, old.sections.nationality).permit).toBe('no');
    expect(problemsOf(s, old, TODAY).map((p) => p.field)).toContain('permit');
  });

  it('a date that is not asked any more makes no other one wrong', () => {
    const [applicant] = sectionsOf(old);
    expect(impossibleDates(applicant, old, TODAY)).toEqual([]);
    old.sections.applicant.movedHere = 'yes';
    expect(impossibleDates(applicant, old, TODAY).map((p) => p.field)).toEqual([
      'leftGermany',
    ]);
  });
});
