import { describe, expect, it } from 'vitest';
import { periodsInText } from './record-text';
import {
  activityProblem,
  flagsOf,
  gapsIn,
  intervalProblem,
  isPartialDate,
  proposeIntervals,
  surelyOverlap,
  unconfirmed,
  type Activity,
} from './rules';
import {
  activityDe,
  dateDe,
  attachedDe,
  intervalDe,
  NO_EVIDENCE_DE,
  replyDe,
  saysAttached,
  supplementDe,
  untranslated,
} from './texts';

let n = 0;
const act = (over: Partial<Activity> = {}): Activity => ({
  id: `a${++n}`,
  kind: 'employment',
  from: '2014',
  to: '2014',
  approximate: false,
  country: 'US',
  institution: 'Test Works',
  address: null,
  notes: null,
  ...over,
});
const period = (from: string, to: string) => ({
  id: `p${from}`,
  from,
  to,
  answer: 'confirmed' as const,
  correctedFrom: null,
  correctedTo: null,
});
const interval = (from: string, to: string, activities: Activity[]) => ({
  id: `i${from}`,
  from,
  to,
  activities,
  explanation: null,
});

describe('dates', () => {
  it('keeps them as exact as the client was', () => {
    expect(['2015', '2015-03', '2015-03-04'].map(dateDe)).toEqual([
      '2015',
      '03/2015',
      '04.03.2015',
    ]);
    expect(
      ['2015', '2015-13', '2015-02-29', '2016-02-29', '15'].map(isPartialDate)
    ).toEqual([true, false, false, true, false]);
  });

  it('says that two entries overlap only when they certainly do', () => {
    const a = act({ from: '2014', to: '2015' });
    expect(surelyOverlap(a, act({ from: '2015', to: '2016' }))).toBe(false);
    expect(
      surelyOverlap(
        act({ from: '2014-01', to: '2015-06' }),
        act({ from: '2015-03', to: '2016' })
      )
    ).toBe(true);
  });

  it('finds the time without an entry, not a few days between two jobs', () => {
    const i = { from: '2014-01-01', to: '2016-12-31' };
    expect(
      gapsIn(i, [
        act({ from: '2014-01', to: '2014-12-20' }),
        act({ from: '2015-01', to: '2015-06' }),
        act({ from: '2016-01', to: null }),
      ])
    ).toEqual([{ from: '2015-07-01', to: '2015-12-31' }]);
  });
});

describe('the periods to ask about', () => {
  const record = [
    { from: '2012-01-01', to: '2012-06-30' },
    { from: '2013-01-01', to: '2013-12-31' },
    { from: '2013-06-01', to: '2014-05-31' },
    { from: '2015-01-01', to: '2015-12-31' },
  ];
  it('are the gaps of the record, or everything from age 17', () => {
    const gaps = [
      { from: '2012-07-01', to: '2012-12-31' },
      { from: '2014-06-01', to: '2014-12-31' },
    ];
    expect(proposeIntervals('gaps', record, '1990-05-04')).toEqual(gaps);
    expect(proposeIntervals('full_history', record, '1990-05-04')).toEqual([
      { from: '2007-05-04', to: '2011-12-31' },
      ...gaps,
    ]);
    expect(proposeIntervals('full_history', record, '1992-02-29')[0].from).toBe(
      '2009-03-01'
    );
  });

  it('reads periods from the text of a letter as a suggestion', () => {
    const text = [
      '| 01.03.2016 - 31.12.2016 | Pflichtbeiträge |',
      '01.02.98–30.06.98 DEÜV',
      'Bitte antworten Sie bis 31.12.2026',
    ].join('\n');
    expect(periodsInText([{ page: 3, text }], 2026)).toEqual([
      {
        from: '2016-03-01',
        to: '2016-12-31',
        page: 3,
        label: 'Pflichtbeiträge',
      },
      { from: '1998-02-01', to: '1998-06-30', page: 3, label: 'DEÜV' },
    ]);
  });
});

describe('an answer', () => {
  const today = '2026-12-31';
  it('needs an employer or school only where there is one', () => {
    expect(activityProblem(act({ institution: null }), today)).toBe(
      'Enter the employer.'
    );
    for (const kind of ['unemployment', 'illness', 'parenting'] as const)
      expect(activityProblem(act({ kind, institution: null }), today)).toBe(
        null
      );
  });
  it('can be an explanation without an entry or a document', () => {
    const i = interval('2014-01-01', '2014-12-31', []);
    expect(intervalProblem(i)).toContain('explain it in your own words');
    expect(intervalProblem({ ...i, explanation: 'I travelled' })).toBe(null);
  });
});

describe('flags', () => {
  it('uses the words of the handover when the work started earlier', () => {
    const german = act({ from: '2015', to: '2015', country: 'DE' });
    const [flag] = flagsOf(
      [period('2016-01-01', '2016-12-31')],
      [interval('2015-01-01', '2015-12-31', [german])]
    );
    expect(flag).toMatchObject({
      kind: 'record_start',
      message:
        "You've indicated that you started working in Germany in 2015, but your insurance record shows contributions starting in 2016. Please check whether this information is correct.",
    });
  });

  it('asks again after the answer changed', () => {
    const i = interval('2014-01-01', '2014-12-31', [
      act({ from: '2014-01', to: '2014-12' }),
      act({ from: '2014-03', to: '2014-05', kind: 'unemployment' }),
    ]);
    const flags = flagsOf([], [i]);
    expect(flags.map((f) => f.kind)).toEqual(['overlap']);
    const said = flags.map((f) => f.key);
    expect(unconfirmed(flagsOf([], [i]), said)).toEqual([]);
    i.activities[1] = { ...i.activities[1], to: '2014-06' };
    expect(unconfirmed(flagsOf([], [i]), said)).toHaveLength(1);
  });

  it('sees a job elsewhere during German contributions', () => {
    const abroad = act({ from: '2014-06', to: '2015-12' });
    const kinds = flagsOf(
      [period('2014-01-01', '2014-12-31')],
      [interval('2015-01-01', '2015-12-31', [abroad])]
    ).map((f) => f.kind);
    expect(kinds).toContain('record_overlap');
  });
});

describe('the German text', () => {
  const base = {
    from: '2014-01-01',
    to: '2014-12-31',
    activities: [act({ approximate: true, notes: 'Night shifts' })],
    explanation: null,
    noEvidence: false,
  };
  it('says that there is no proof only after the explicit statement', () => {
    expect(intervalDe(base)).not.toContain('Nachweis');
    expect(intervalDe({ ...base, noEvidence: true })).toContain(NO_EVIDENCE_DE);
    expect(NO_EVIDENCE_DE).toBe(
      'Für diesen Zeitraum liegen unserem Mandanten keine Nachweise mehr vor.'
    );
  });
  it('keeps the English words apart until staff translated them', () => {
    const text = activityDe(base.activities[0]);
    expect(text).toContain('2014 bis 2014 (ungefähre Angabe): Beschäftigung');
    expect(text).toContain('Vereinigte Staaten');
    expect(untranslated(text)).toBe(true);
    expect(untranslated(supplementDe({ ...base, documents: false }))).toBe(
      true
    );
    expect(untranslated(supplementDe({ ...base, documents: true }))).toBe(
      false
    );
  });
  it('says that documents are enclosed only by naming them', () => {
    expect(attachedDe([])).toBe(null);
    expect(attachedDe(['Payslip 2013.pdf'])).toBe(
      'Folgender Nachweis zu diesem Zeitraum ist beigefügt:\n– Payslip 2013.pdf'
    );
    expect(attachedDe(['a.pdf', 'b\n.pdf'])).toBe(
      'Folgende Nachweise zu diesem Zeitraum sind beigefügt:\n– a.pdf\n– b .pdf'
    );
    // No draft says it by itself.
    for (const draft of [
      intervalDe(base),
      supplementDe({ ...base, documents: true }),
    ])
      expect(saysAttached(draft)).toBe(false);
    for (const said of [
      'Nachweise sind beigefügt.',
      'Anbei der Nachweis.',
      'Den Nachweis fügen wir bei.',
      'Die Belege liegen bei.',
      'Siehe die beigefügten Unterlagen',
    ])
      expect(saysAttached(said), said).toBe(true);
    expect(saysAttached('Beschäftigung bei Test Works')).toBe(false);
  });
  it('names the case and the letter', () => {
    const text = replyDe({
      name: 'Test Person',
      vsnr: '11010190Q501',
      letterDate: '2026-12-01',
      items: ['A', 'B'],
    });
    expect(text).toContain('Versicherungsnummer 11010190Q501, Test Person');
    expect(text).toContain('vom 01.12.2026');
  });
});
