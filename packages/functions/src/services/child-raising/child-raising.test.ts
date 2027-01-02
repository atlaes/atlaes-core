/**
 * The V0800/V0805 questionnaire without a database (launch task 89): one
 * test per branch of the handover's table, what is asked, the German text,
 * and the PDF filler on a small form made here.
 */

import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  AnswerError,
  applyChange,
  branches,
  cleanSection,
  emptyAnswers,
  isBefore,
  impossibleDates,
  isPartialDate,
  neededEvidence,
  problemsOf,
  progressOf,
  sectionsOf,
  type Answers,
  type Values,
} from './engine';
import {
  contentHash,
  formsOf,
  germanText,
  toReview,
  inGerman,
  type Applicant,
} from './forms';
import {
  fillForm,
  sheetsOf,
  templates,
  type FormTemplate,
} from './official-forms';
import { changesBetween } from './changes';
import { SECTIONS } from './questions';
import { branchesOf, childConfirmation } from './supplements';

const TODAY = '2027-01-10';
const APPLICANT: Applicant = {
  lastName: 'Specimen',
  firstName: 'Asha',
  birthName: null,
  formerNames: null,
  dateOfBirth: '1980-03-12',
  placeOfBirth: 'Pune',
  nationality: 'IN',
  currentAddressLine1: '1 Example Road',
  currentAddressLine2: null,
  currentPostalCode: '411001',
  currentCity: 'Pune',
  currentCountry: 'IN',
  vsnr: '65120380S512',
  sex: 'female',
  germanCity: 'Berlin',
};
const child = (relation: string, firstName = 'Kim'): Values => ({
  firstName,
  lastName: 'Specimen',
  birthDate: '2010-05-04',
  birthPlace: 'Berlin',
  birthCountry: 'DE',
  citizenship: 'German',
  relation,
  sameName: 'yes',
  sinceBirth: 'no',
  raised: [{ from: '2010-05', to: '', country: 'DE' }],
});
const make = (
  role: string,
  relations: string[],
  care: Values = {},
  more: Record<string, Values> = {}
): Answers => {
  const keys = relations.map((_, i) => `c${i + 1}`);
  return {
    ...emptyAnswers(),
    children: keys,
    sections: {
      applicant: {
        role,
        dataConfirmed: 'yes',
        movedHere: 'yes',
        movedToGermany: '2005',
      },
      care,
      ...Object.fromEntries(
        keys.map((k, i) => [`child:${k}`, child(relations[i], `Kim${i + 1}`)])
      ),
      ...more,
    },
  };
};
const forms = (a: Answers) => formsOf(a, APPLICANT).map((f) => f.formKey);
const ids = (a: Answers) => sectionsOf(a).map((s) => s.id);

describe('which V0805 is needed', () => {
  const kids = (...relation: string[]) =>
    relation.map((r, i) => ({ key: `c${i + 1}`, relation: r }));
  const mother = { role: 'mother', arrangement: 'joint', interrupted: 'no' };

  it.each(['step', 'foster'])('§ 2: one for a %s child only', (relation) => {
    const b = branchesOf({
      ...mother,
      otherPrimary: 'no',
      children: kids('biological', relation),
    });
    expect(b.supplements).toEqual([
      { childKey: 'c2', reasons: ['step_or_foster'] },
    ]);
  });

  it.each(['father', 'civil_partner', 'same_sex_spouse'])(
    '§ 11: %s: one per biological or adopted child, no § 11.1–11.3',
    (role) => {
      const b = branchesOf({ role, children: kids('biological', 'adopted') });
      expect(b.supplements).toEqual([
        { childKey: 'c1', reasons: ['applicant_role'] },
        { childKey: 'c2', reasons: ['applicant_role'] },
      ]);
      expect(b).toMatchObject({
        asks11: false,
        asks112: false,
        confirmation113: false,
        asks12: true,
      });
    }
  );

  it('§ 11: answers of § 11.1 from before the role was changed count no more', () => {
    const b = branchesOf({
      role: 'father',
      arrangement: 'mixed',
      interrupted: 'yes',
      otherPrimary: 'mostly',
      children: kids('biological'),
    });
    expect(b.supplements[0].reasons).toEqual(['applicant_role']);
  });

  it('§ 11.1: interrupted care: every child, on to § 12', () => {
    const b = branchesOf({
      role: 'mother',
      arrangement: 'sole',
      interrupted: 'yes',
      children: kids('biological', 'biological'),
    });
    expect(b.supplements.map((s) => s.reasons)).toEqual([
      ['interrupted'],
      ['interrupted'],
    ]);
    expect(b).toMatchObject({ asks12: true, asks112: false });
  });

  it('§ 11.1: sole and joint care: every child, on to § 12', () => {
    const b = branchesOf({
      role: 'mother',
      arrangement: 'mixed',
      interrupted: 'no',
      children: kids('biological'),
    });
    expect(b.supplements[0].reasons).toEqual(['mixed_care']);
    expect(b).toMatchObject({ asks12: true, confirmation113: false });
  });

  it('§ 11.2: the other parent had most of the care: every child', () => {
    const b = branchesOf({
      ...mother,
      otherPrimary: 'mostly',
      children: kids('biological', 'biological'),
    });
    expect(b.supplements.map((s) => s.reasons)).toEqual([
      ['other_parent_primary'],
      ['other_parent_primary'],
    ]);
    expect(b).toMatchObject({ asks12: true, confirmation113: false });
  });

  it('§ 11.1: continuous sole care: none, and § 12 is skipped', () => {
    const b = branchesOf({
      role: 'mother',
      arrangement: 'sole',
      interrupted: 'no',
      children: kids('biological'),
    });
    expect(b.supplements).toEqual([]);
    expect(b).toMatchObject({ asks12: false, confirmation113: false });
  });

  it('§ 11.3: uninterrupted joint care: the confirmation, no form', () => {
    const b = branchesOf({
      ...mother,
      otherPrimary: 'no',
      children: kids('biological'),
    });
    expect(b.supplements).toEqual([]);
    expect(b).toMatchObject({ confirmation113: true, asks12: true });
  });

  it('several reasons for one child: one form with all of them', () => {
    const b = branchesOf({
      role: 'mother',
      arrangement: 'mixed',
      interrupted: 'yes',
      children: kids('foster', 'biological'),
    });
    expect(b.supplements).toEqual([
      {
        childKey: 'c1',
        reasons: ['step_or_foster', 'interrupted', 'mixed_care'],
      },
      { childKey: 'c2', reasons: ['interrupted', 'mixed_care'] },
    ]);
  });

  it('an unknown answer decides nothing and is shown to staff', () => {
    const b = branchesOf({
      ...mother,
      otherPrimary: 'unknown',
      children: kids('unknown'),
    });
    expect(b.supplements).toEqual([]);
    expect(b.confirmation113).toBe(false);
    expect(b.review).toHaveLength(2);
    expect(
      branchesOf({
        role: 'unknown',
        arrangement: 'unknown',
        interrupted: 'unknown',
        children: [],
      }).review
    ).toHaveLength(3);
  });

  it('V0805 § 4.4 only after a time of joint care', () => {
    expect(childConfirmation([{ who: 'me_alone' }])).toBe(false);
    expect(childConfirmation([{ who: 'me_alone' }, { who: 'joint_me' }])).toBe(
      true
    );
  });
});

describe('the acceptance case: two biological children and a foster child', () => {
  const father = make('father', ['biological', 'biological', 'foster']);

  it('one V0800 with an additional sheet and three V0805', () => {
    expect(forms(father)).toEqual([
      'v0800',
      'v0805:c1',
      'v0805:c2',
      'v0805:c3',
    ]);
    const sheets = sheetsOf(formsOf(father, APPLICANT)[0]);
    expect(sheets).toHaveLength(2);
    const third = Object.fromEntries(sheets[1].map((e) => [e.key, e.value]));
    expect(third['child1.firstName']).toBe('Kim3');
    expect(third['applicant.lastName']).toBe('Specimen');
  });

  it('separate evidence for each child', () => {
    expect(
      neededEvidence(father).map((e) => `${e.childKey}:${e.kind}`)
    ).toEqual([
      'c1:birth_certificate',
      'c2:birth_certificate',
      'c3:birth_certificate',
      'c3:relation_proof',
    ]);
  });

  it('a mother instead: only the foster child, then as care changes', () => {
    const mother = (care: Values) =>
      forms(make('mother', ['biological', 'biological', 'foster'], care));
    const all = ['v0800', 'v0805:c1', 'v0805:c2', 'v0805:c3'];
    const one = ['v0800', 'v0805:c3'];
    expect(mother({ arrangement: 'sole', interrupted: 'no' })).toEqual(one);
    expect(mother({ arrangement: 'mixed', interrupted: 'no' })).toEqual(all);
    expect(mother({ arrangement: 'sole', interrupted: 'yes' })).toEqual(all);
    expect(
      mother({
        arrangement: 'joint',
        interrupted: 'no',
        otherPrimary: 'mostly',
      })
    ).toEqual(all);
    expect(
      mother({ arrangement: 'joint', interrupted: 'no', otherPrimary: 'no' })
    ).toEqual(one);
  });
});

describe('what is asked', () => {
  it('only what applies', () => {
    const a = make('mother', ['biological'], {
      arrangement: 'sole',
      interrupted: 'no',
    });
    expect(ids(a)).toEqual([
      'applicant',
      'child:c1',
      'residence',
      'provision',
      'income',
      'abroad',
      'refugee',
      'resettler',
      'nationality',
      'service',
      'care',
      'support',
    ]);
    a.sections.abroad = { abroad: 'yes' };
    expect(ids(a)).toEqual(expect.arrayContaining(['work', 'insurance']));
  });

  it('about the mother only when the applicant is not her', () => {
    const fields = (role: string, relation: string) =>
      sectionsOf(
        make(role, [relation], { arrangement: 'mixed', interrupted: 'no' })
      )
        .find((s) => s.kind === 'supplement')!
        .fields.map((f) => f.key);
    expect(fields('father', 'biological')).toContain('motherName');
    expect(fields('mother', 'biological')).not.toContain('motherName');
    expect(fields('mother', 'foster')).toContain('motherName');
    expect(fields('mother', 'biological')).not.toContain('relationSince');
    expect(fields('mother', 'adopted')).toContain('relationSince');
  });

  it('a time in § 4 of the V0805 asks for the other parent', () => {
    const a = make('father', ['biological']);
    expect(ids(a)).not.toContain('child_confirmation:c1');
    a.sections['supplement:c1'] = {
      care: [{ from: '2010', to: '', who: 'joint_equal' }],
    };
    expect(ids(a)).toContain('child_confirmation:c1');
  });

  it('every key is there once in its section', () => {
    for (const s of Object.values(SECTIONS)) {
      const keys = s.fields.map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const f of s.fields)
        for (const w of f.when ?? []) expect(keys).toContain(w.field);
    }
  });
});

describe('answers', () => {
  const a = make('father', ['biological']);
  const [applicant, first] = sectionsOf(a);

  it('dates are as exact as they are known, and real', () => {
    for (const d of ['2003', '2003-05', '2003-05-31'])
      expect(isPartialDate(d)).toBe(true);
    for (const d of ['2003-13', '2003-02-30', '1899', '03.05.2003', ''])
      expect(isPartialDate(d)).toBe(false);
    expect(isBefore('2003', '2003-05')).toBe(false);
    expect(isBefore('2002-12', '2003')).toBe(true);
  });

  it('keeps what belongs there and refuses what cannot be', () => {
    expect(
      cleanSection(first, {
        firstName: ' Kim ',
        role: 'x',
        raised: [{ from: '2010' }, {}],
      })
    ).toMatchObject({
      firstName: 'Kim',
      raised: [{ from: '2010', to: '', country: '' }],
    });
    expect(cleanSection(first, {})).not.toHaveProperty('role');
    expect(() => cleanSection(applicant, { role: 'king' })).toThrow(
      AnswerError
    );
    expect(() => cleanSection(first, { birthDate: '4 May' })).toThrow(
      /not a date/
    );
    expect(() => cleanSection(first, { raised: 'x' })).toThrow(AnswerError);
    expect(() => cleanSection(first, { firstName: 'x'.repeat(201) })).toThrow(
      /at most 200/
    );
  });

  it('children come and go; a page nobody asked is refused', () => {
    const two = applyChange(a, { addChild: true }, 'c9');
    expect(two.children).toEqual(['c1', 'c9']);
    expect(a.children).toEqual(['c1']);
    const one = applyChange(two, { removeChild: 'c1' }, '');
    expect(one.children).toEqual(['c9']);
    expect(one.sections['child:c1']).toBeUndefined();
    expect(() =>
      applyChange(one, { section: 'child:c1', values: {} }, '')
    ).toThrow(/not asked/);
    const noted = applyChange(
      a,
      { evidence: 'c1:birth_certificate', note: ' Lost ' },
      ''
    );
    expect(noted.noEvidence).toEqual({ 'c1:birth_certificate': 'Lost' });
    expect(() =>
      applyChange(a, { evidence: 'c1:relation_proof', note: 'x' }, '')
    ).toThrow(AnswerError);
  });

  it('names what is missing, the wrong order and the future', () => {
    const b = structuredClone(a);
    b.sections['child:c1'].raised = [
      { from: '2012', to: '2011-06', country: 'DE' },
    ];
    b.sections['child:c1'].birthPlace = '';
    b.sections['child:c1'].birthDate = '2030';
    expect(problemsOf(first, b, TODAY).map((p) => p.field)).toEqual([
      'birthPlace',
      'birthDate',
      'raised.0.from',
      'raised.0.to',
    ]);
    expect(problemsOf(first, a, TODAY)).toEqual([]);
  });

  it('progress in all and by child; a certificate is a step', () => {
    const two = make('father', ['biological', 'biological']);
    const before = progressOf(two, new Set(), TODAY);
    // Child, supplement, birth certificate.
    expect(before.children[0]).toEqual({ key: 'c1', done: 1, total: 3 });
    const after = progressOf(two, new Set(['c1:birth_certificate']), TODAY);
    expect(after.children.map((c) => c.done)).toEqual([2, 1]);
    two.noEvidence['c2:birth_certificate'] = 'Lost in a fire';
    expect(progressOf(two, new Set(), TODAY).children[1].done).toBe(2);
  });
});

describe('forms and German text', () => {
  const care = {
    arrangement: 'joint',
    interrupted: 'no',
    otherPrimary: 'no',
  };
  const a = make('mother', ['biological'], care, {
    confirmation: { canSign: 'no', reason: 'deceased', explanation: 'old' },
  });

  it('the same answers in both languages', () => {
    const [f] = formsOf(a, APPLICANT);
    const entry = (key: string) => f.entries.find((e) => e.key === key)!;
    expect(entry('child1.birthDate')).toMatchObject({
      value: '4 May 2010',
      valueDe: '04.05.2010',
    });
    expect(entry('child1.raised.1.from')).toMatchObject({
      value: 'May 2010',
      valueDe: '05.2010',
    });
    expect(entry('applicant.role')).toMatchObject({
      value: 'Mother',
      valueDe: 'Mutter',
    });
    expect(entry('applicant.nationality').valueDe).toBe('Indien');
    expect(f.parent).toBe('reason');
    const text = germanText(f);
    expect(text).toContain('Vorname des Kindes: Kim1');
    expect(text).toContain('verstorben');
    // Asked for another reason only.
    expect(text).not.toContain('old');
    expect(entry('applicant.dataConfirmed')).toBeUndefined();
  });

  it('answers that no longer apply are in no form, and come back', () => {
    const b = structuredClone(a);
    b.sections.care.arrangement = 'sole';
    const [f] = formsOf(b, APPLICANT);
    expect(f.parent).toBe('none');
    expect(f.entries.some((e) => e.key.startsWith('confirmation.'))).toBe(
      false
    );
    b.sections.care.arrangement = 'joint';
    expect(contentHash(formsOf(b, APPLICANT)[0])).toBe(
      contentHash(formsOf(a, APPLICANT)[0])
    );
  });

  it('a change for one child leaves the form of the other as it was', () => {
    const two = make('father', ['biological', 'biological']);
    const hash = (x: Answers) =>
      Object.fromEntries(
        formsOf(x, APPLICANT).map((f) => [f.formKey, contentHash(f)])
      );
    const before = hash(two);
    const changed = structuredClone(two);
    changed.sections['supplement:c2'] = { householdFrom: '2011' };
    const after = hash(changed);
    expect(after['v0805:c1']).toBe(before['v0805:c1']);
    expect(after.v0800).toBe(before.v0800);
    expect(after['v0805:c2']).not.toBe(before['v0805:c2']);
  });

  it("staff's German for the client's own words", () => {
    const b = make('mother', ['biological'], care, {
      service: {
        foreignForces: 'yes',
        foreignForcesPeriods: [
          { from: '2010', to: '', with: 'I worked for an army' },
        ],
      },
    });
    const [f] = formsOf(b, APPLICANT);
    const e = f.entries.find(
      (x) => x.key === 'service.foreignForcesPeriods.1.with'
    )!;
    expect(e.own).toBe(true);
    expect(germanText(f)).toContain('I worked for an army');
    expect(
      germanText(inGerman(f, { 'I worked for an army': 'bei einer Armee' }))
    ).toContain('bei einer Armee');
    const translated = inGerman(f, { [e.raw]: 'bei einer Armee' });
    // Only a signed German PDF changes with it.
    expect(contentHash(translated)).toBe(contentHash(f));
    expect(contentHash(translated, true)).not.toBe(contentHash(f, true));
  });

  it('lists what is not known for staff', () => {
    const b = structuredClone(a);
    b.sections['child:c1'].birthPlace = 'unknown';
    expect(toReview(b)).toEqual([
      expect.stringContaining('Kim1 Specimen: Place of birth'),
    ]);
    expect(
      formsOf(b, APPLICANT)[0].entries.find(
        (e) => e.key === 'child1.birthPlace'
      )
    ).toMatchObject({ value: 'Not known', valueDe: 'nicht bekannt' });
  });
});

describe('dates that cannot be true', () => {
  const at = (id: string, values: Values) => {
    const a = make('father', ['foster', 'biological']);
    a.sections[id] = { ...a.sections[id], ...values };
    const section = sectionsOf(a).find((s) => s.id === id)!;
    return impossibleDates(section, a, TODAY).map((p) => p.field);
  };
  it.each<[string, Values, string[]]>([
    ['child:c1', { raised: [{ from: '2010-04', to: '' }] }, ['raised.0.from']],
    // No more exact than it is known.
    ['child:c1', { raised: [{ from: '2010', to: '' }] }, []],
    ['child:c1', { birthDate: 'unknown', raised: [{ from: '1999' }] }, []],
    ['child:c1', { birthDate: '2028' }, ['birthDate', 'raised.0.from']],
    ['child:c1', { deathDate: '2010-05-03' }, ['deathDate']],
    ['applicant', { leftGermany: '2004' }, ['leftGermany']],
    ['supplement:c1', { householdFrom: '2009' }, ['householdFrom']],
    [
      'supplement:c1',
      { householdFrom: '2012', householdTo: '2011' },
      ['householdTo'],
    ],
    ['supplement:c1', { relationSince: '2009-12' }, ['relationSince']],
    [
      'supplement:c1',
      { care: [{ from: '2011', to: '2027-02', who: 'me_alone' }] },
      ['care.0.to'],
    ],
    ['residence', { periods: [{ from: '1999', to: '2001' }] }, []],
    [
      'residence',
      { periods: [{ from: '2001', to: '1999' }] },
      ['periods.0.to'],
    ],
  ])('%s %j', (id, values, wrong) => {
    expect(at(id, values)).toEqual(wrong);
  });

  it('a permit can end in the future, but not before it was issued', () => {
    const permit = (until: string) =>
      at('nationality', {
        then: 'other',
        permit: 'yes',
        permits: [{ kind: 'EU', issued: '2020', until }],
      });
    expect(permit('2030')).toEqual([]);
    expect(permit('2019')).toEqual(['permits.0.until']);
  });

  it('care in § 12 counts from the first child', () => {
    const a = make('mother', ['biological', 'biological'], {
      arrangement: 'joint',
      interrupted: 'no',
      otherPrimary: 'no',
    });
    a.sections['child:c2'].birthDate = '2013';
    const wrong = (from: string) => {
      a.sections.carers = { periods: [{ from, to: '2012', who: 'me' }] };
      const section = sectionsOf(a).find((s) => s.id === 'carers')!;
      return impossibleDates(section, a, TODAY);
    };
    expect(wrong('2011')).toEqual([]);
    expect(wrong('2009')).toMatchObject([
      { field: 'periods.0.from', label: 'From' },
    ]);
  });
});

describe('what a correction changed', () => {
  it('questions, rows, children and reasons, old and new', () => {
    const before = make('mother', ['biological', 'biological']);
    const after = structuredClone(before);
    after.sections['child:c1'].relation = 'adopted';
    after.sections['child:c1'].raised = [];
    after.noEvidence['c1:birth_certificate'] = 'Lost';
    after.children = ['c1'];
    delete after.sections['child:c2'];
    expect(changesBetween(before, before)).toEqual([]);
    expect(changesBetween(before, after)).toEqual([
      {
        section: 'Children',
        label: 'Child in this request',
        from: 'Kim2 Specimen',
        to: null,
      },
      {
        section: 'The child (Kim1 Specimen)',
        label: 'What is the child to you?',
        from: 'My biological child',
        to: 'My adopted child',
      },
      {
        section: 'The child (Kim1 Specimen)',
        label: 'When did you raise this child? (1)',
        from: 'From: May 2010; Where did you live with the child?: Germany',
        to: null,
      },
      {
        section: 'Certificates (Kim1 Specimen)',
        label: expect.stringContaining('why it cannot be sent'),
        from: null,
        to: 'Lost',
      },
    ]);
  });
});

describe('the PDF', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  );
  async function template(): Promise<FormTemplate> {
    const doc = await PDFDocument.create();
    const form = doc.getForm();
    for (let i = 0; i < 2; i++) {
      const page = doc.addPage([400, 400]);
      const at = { x: 20, width: 200, height: 20 };
      if (i === 0) {
        form.createTextField('name').addToPage(page, { ...at, y: 300 });
        form.createCheckBox('mother').addToPage(page, { ...at, y: 260 });
        form.createTextField('signed').addToPage(page, { ...at, y: 40 });
      } else {
        form.createTextField('child_a').addToPage(page, { ...at, y: 300 });
        form.createTextField('child_b').addToPage(page, { ...at, y: 260 });
      }
    }
    return {
      edition: '45024',
      pdf: await doc.save(),
      map: {
        text: {
          'applicant.lastName': { field: 'name' },
          'child1.firstName': { field: 'child_a' },
          'child2.firstName': { field: 'child_b' },
          'child1.birthDate': { page: 1, x: 250, y: 300 },
        },
        choice: { 'applicant.role': { mother: { field: 'mother' } } },
        signature: { page: 0, x: 20, y: 80, height: 20 },
        signatureDate: { field: 'signed' },
        childPages: [1],
      },
    };
  }
  const care = { arrangement: 'sole', interrupted: 'no' };

  it('there is no official file yet: the one gap', () => {
    expect(templates.get('v0800')).toBeNull();
    expect(templates.get('v0805')).toBeNull();
  });

  it('is filled, with a sheet more for a third child, and signed', async () => {
    const three = make('mother', ['biological', 'biological', 'adopted'], care);
    const [content] = formsOf(three, APPLICANT);
    const t = await template();
    const preview = await fillForm(t, content, null);
    const signed = await fillForm(t, content, {
      png: PNG,
      date: new Date('2027-01-10T10:00:00Z'),
    });
    const doc = await PDFDocument.load(signed.pdf);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getForm().getFields()).toHaveLength(0);
    expect(signed.pdf.length).toBeGreaterThan(preview.pdf.length);
    // No answer is lost without a word.
    expect(signed.notPlaced).toContain('child1.birthPlace');
    expect(signed.notPlaced).not.toContain('child1.firstName');
    expect(signed.notPlaced).not.toContain('applicant.role');
  });

  it('refuses a file that does not have the mapped fields', async () => {
    const t = await template();
    t.map.text['child1.lastName'] = { field: 'other_edition' };
    const [content] = formsOf(make('mother', ['biological'], care), APPLICANT);
    await expect(fillForm(t, content, null)).rejects.toThrow(
      /mapped edition 45024.*other_edition/
    );
  });
});
