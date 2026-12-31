import { describe, expect, it } from 'vitest';
import {
  a1002Age,
  A1002_DECISIONS,
  checksStop,
  checkStates,
  gprChecks,
  type CheckedDocument,
  type SavedAnswer,
} from './claim-check-rules';

const day = (d: string) => new Date(`${d}T10:00:00Z`);
const doc = (id: string, role: string, on = '2026-11-01'): CheckedDocument => ({
  documentId: id,
  role,
  addedAt: day(on),
  uploadedAt: day(on),
});
const docs = [doc('p1', 'passport'), doc('a1', 'certified_id_form')];
const saved = (
  item: string,
  documentVersion: string,
  answer: SavedAnswer['answer'] = 'ok'
): [string, SavedAnswer] => [
  item,
  {
    item,
    answer,
    note: null,
    certifiedOn: null,
    documentVersion,
    answeredBy: 'staff@example.com',
    answeredAt: day('2026-11-02'),
  },
];
const none = { ticks: null, at: null };
const states = (
  answers: [string, SavedAnswer][],
  files = docs,
  earlier: Parameters<typeof checkStates>[0]['earlier'] = none
) =>
  checkStates({
    survivor: false,
    docs: files,
    saved: new Map(answers),
    earlier,
  });
const of = (list: ReturnType<typeof states>, key: string) =>
  list.find((s) => s.key === key)!;

describe('the GPR checklist', () => {
  it('has the five decisions about the A1002, each on its own', () => {
    expect(A1002_DECISIONS.map((d) => d.label)).toEqual([
      'Customer signature',
      'Completed date',
      'Certification',
      'Official signature',
      'Official stamp or seal',
    ]);
    const keys = gprChecks(false).map((c) => c.key);
    for (const d of A1002_DECISIONS) expect(keys).toContain(d.key);
    expect(gprChecks(true).map((c) => c.key)).not.toContain('abmeldung');
  });

  it('counts an answer only for the files it was given for', () => {
    const answers = [
      saved('a1002_official_stamp', 'a1'),
      saved('passport', 'p1'),
    ];
    expect(of(states(answers), 'a1002_official_stamp').answer).toBe('ok');
    const renewed = states(answers, [docs[0], doc('a2', 'certified_id_form')]);
    expect(of(renewed, 'a1002_official_stamp')).toMatchObject({
      answer: null,
      outdated: true,
      version: 'a2',
    });
    expect(of(renewed, 'passport').answer).toBe('ok');
  });

  it('keeps the ticks of an earlier approval, for files that are not newer', () => {
    const earlier = {
      ticks: { passport: true, a1002: true },
      at: day('2026-11-05'),
    };
    const list = states([], docs, earlier);
    expect(of(list, 'passport')).toMatchObject({
      answer: 'ok',
      fromEarlierApproval: true,
    });
    for (const d of A1002_DECISIONS) expect(of(list, d.key).answer).toBe('ok');
    expect(of(list, 'bank').answer).toBeNull();
    const newer = states(
      [],
      [docs[0], doc('a2', 'certified_id_form', '2026-11-06')],
      earlier
    );
    expect(of(newer, 'a1002_date').answer).toBeNull();
    expect(of(newer, 'passport').answer).toBe('ok');
  });

  it('names what is wrong and what is open', () => {
    const all = gprChecks(false).map((c) =>
      saved(c.key, of(states([]), c.key).version)
    );
    expect(checksStop(states(all))).toBeNull();
    const last = all.filter(([k]) => k !== 'a1002_official_stamp');
    expect(checksStop(states(last))).toBe(
      'not checked yet: A1002: Official stamp or seal'
    );
    expect(
      checksStop(
        states([...last, saved('a1002_official_stamp', 'a1', 'not_ok')])
      )
    ).toBe('not in order: A1002: Official stamp or seal');
  });
});

describe('the age of the certified A1002', () => {
  const age = (over: Partial<Parameters<typeof a1002Age>[0]>) =>
    a1002Age({
      certifiedOn: '2026-10-15',
      uploadedOn: '2026-11-20',
      fileFrom: null,
      today: '2027-01-15',
      validity: { months: 3, withoutDate: 'upload' },
      ...over,
    });

  it('is valid through exactly three months', () => {
    expect(age({})).toMatchObject({
      basis: 'form',
      validUntil: '2027-01-15',
      tooOld: false,
    });
    expect(age({ today: '2027-01-16' }).tooOld).toBe(true);
    // The last day of a shorter month.
    expect(age({ certifiedOn: '2026-11-30' }).validUntil).toBe('2027-02-28');
  });

  it('goes by the date on the form, without one by the upload', () => {
    expect(age({ certifiedOn: null, today: '2027-02-20' })).toMatchObject({
      basis: 'upload',
      date: '2026-11-20',
      tooOld: false,
    });
    expect(age({ certifiedOn: null, today: '2027-02-21' }).tooOld).toBe(true);
    expect(
      age({
        certifiedOn: null,
        validity: { months: 3, withoutDate: 'staff' },
      }).basis
    ).toBeNull();
  });

  it('follows the setting and warns about the filing date', () => {
    expect(
      age({
        today: '2027-02-15',
        validity: { months: 4, withoutDate: 'upload' },
      }).tooOld
    ).toBe(false);
    expect(age({ fileFrom: '2027-02-01' })).toMatchObject({
      tooOld: false,
      tooOldWhenFiled: true,
    });
    expect(age({ fileFrom: '2027-01-15' }).tooOldWhenFiled).toBe(false);
  });
});
