/** The figures of ch. 12-6 on made-up claims; "today" is fixed. */
import { describe, expect, it } from 'vitest';
import {
  entriesOf,
  figuresOf,
  LISTS,
  measure,
  median,
  rowOf,
  COMPLAINT_WINDOWS,
  type ClaimFacts,
} from './measures';
import { timelineOf, type OfficeChange } from './timeline';

const TODAY = '2026-12-31';
let n = 0;
const claim = (over: Partial<ClaimFacts> = {}): ClaimFacts => ({
  claimId: `c${++n}`,
  claimant: `Test ${n}`,
  filings: ['2026-01-10'],
  office: 'DRV Bund',
  changes: [],
  decisions: [],
  notedOn: null,
  settled: false,
  ended: null,
  complaints: [],
  unconfirmedDecision: false,
  moveReported: false,
  ...over,
});
const moved = (
  effectiveOn: string,
  office: string,
  previousOffice: string | null = null
): OfficeChange => ({ kind: 'transfer', effectiveOn, office, previousOffice });
const byHand = (
  effectiveOn: string,
  office: string | null,
  previousOffice: string | null = null
): OfficeChange => ({ kind: 'staff', effectiveOn, office, previousOffice });
const decided = (
  date: string | null,
  office: string | null = null,
  receivedOn: string | null = date
) => ({
  date,
  receivedOn,
  office,
  answered: false,
});
const sent = (sentOn: string, office: string | null = null) => ({
  sentOn,
  office,
});
const m = (over: Partial<ClaimFacts>) => measure(claim(over), TODAY);
const row = (claims: ReturnType<typeof measure>[], key: string | null = null) =>
  rowOf(claims, key ? { key, name: key } : null, TODAY);

describe('who had the claim when', () => {
  const at = (changes: OfficeChange[], current: string | null) =>
    timelineOf('2026-01-10', changes, current, TODAY);

  it('keeps the office before a transfer, and a return', () => {
    expect(at([], 'DRV Bund').stints).toEqual([
      { office: 'DRV Bund', from: '2026-01-10' },
    ]);
    expect(
      at(
        [
          moved('2026-03-01', 'DRV Rheinland', 'DRV Bund'),
          moved('2026-05-01', 'DRV Bund', 'DRV Rheinland'),
        ],
        'DRV Bund'
      ).stints.map((s) => [s.office, s.from])
    ).toEqual([
      ['DRV Bund', '2026-01-10'],
      ['DRV Rheinland', '2026-03-01'],
      ['DRV Bund', '2026-05-01'],
    ]);
  });

  it('puts a transfer that was filed late in its place', () => {
    expect(
      at(
        [
          moved('2026-05-01', 'DRV Nord', 'DRV Bund'),
          moved('2026-03-01', 'DRV Hessen'),
        ],
        'DRV Nord'
      ).stints.map((s) => s.office)
    ).toEqual(['DRV Bund', 'DRV Hessen', 'DRV Nord']);
  });

  it('counts a call and the letter about one transfer once', () => {
    expect(
      at(
        [
          moved('2026-03-05', 'DRV Nord', 'DRV Bund'),
          moved('2026-03-01', 'Deutsche Rentenversicherung Nord'),
        ],
        'DRV Nord'
      ).stints.map((s) => s.from)
    ).toEqual(['2026-01-10', '2026-03-01']);
  });

  it('takes the last of two transfers on one day', () => {
    expect(
      at(
        [
          moved('2026-03-01', 'DRV Nord', 'DRV Bund'),
          moved('2026-03-01', 'DRV Hessen', 'DRV Nord'),
        ],
        'DRV Hessen'
      ).stints.map((s) => s.office)
    ).toEqual(['DRV Bund', 'DRV Hessen']);
  });

  it('takes an office saved by hand as a correction, and says so', () => {
    const t = at([byHand('2026-04-01', 'DRV Nord', 'DRV Bund')], 'DRV Nord');
    expect(t.stints).toEqual([{ office: 'DRV Nord', from: '2026-01-10' }]);
    expect(t.handChanged).toBe(true);
    // Before posting, or the first entry: nothing to explain.
    expect(
      at([byHand('2026-01-02', 'DRV Nord', 'DRV Bund')], 'DRV Nord').handChanged
    ).toBe(false);
    expect(at([byHand('2026-04-01', 'DRV Nord')], 'DRV Nord').handChanged).toBe(
      false
    );
  });

  it('gives the claim back to the first office when the transfer is recorded after the change by hand', () => {
    const t = at(
      [
        byHand('2026-04-01', 'DRV Nord', 'DRV Bund'),
        moved('2026-03-20', 'DRV Nord', 'DRV Nord'),
      ],
      'DRV Nord'
    );
    expect(t).toMatchObject({
      stints: [
        { office: 'DRV Bund', from: '2026-01-10' },
        { office: 'DRV Nord', from: '2026-03-20' },
      ],
      handChanged: false,
    });
  });

  it('does not invent the office before a transfer', () => {
    expect(at([moved('2026-03-01', 'DRV Nord')], 'DRV Nord').stints[0]).toEqual(
      { office: null, from: '2026-01-10' }
    );
  });
});

describe('time to decision', () => {
  it('runs from the original posting, and for an office from taking it on', () => {
    const x = m({
      office: 'DRV Rheinland',
      changes: [moved('2026-03-01', 'DRV Rheinland', 'DRV Bund')],
      decisions: [decided('2026-04-10')],
    });
    expect(x.handling).toMatchObject({ state: 'decided', days: 90 });
    expect(x.offices).toMatchObject([
      { office: 'bund', state: 'transferred', days: null },
      { office: 'rheinland', state: 'decided', days: 40 },
    ]);
    expect(row([x]).handling).toMatchObject({ total: 1, moved: 1 });
  });

  it('counts a claim once per office after a return, from the return', () => {
    const x = m({
      changes: [
        moved('2026-03-01', 'DRV Rheinland', 'DRV Bund'),
        moved('2026-05-01', 'DRV Bund', 'DRV Rheinland'),
      ],
      decisions: [decided('2026-05-11')],
    });
    expect(x.offices.map((o) => [o.office, o.state, o.days])).toEqual([
      ['bund', 'decided', 10],
      ['rheinland', 'transferred', null],
    ]);
  });

  it('keeps missing and impossible dates apart from unresolved claims', () => {
    const state = (over: Partial<ClaimFacts>) => m(over).handling.state;
    expect(state({})).toBe('open');
    expect(state({ decisions: [decided(null)] })).toBe('missing_date');
    expect(state({ notedOn: '2026-04-01' })).toBe('missing_date');
    // The money is no decision date.
    expect(state({ settled: true })).toBe('missing_date');
    expect(state({ decisions: [decided('2025-12-01')] })).toBe(
      'inconsistent_date'
    );
    expect(state({ decisions: [decided('2027-02-01')] })).toBe(
      'inconsistent_date'
    );
    expect(state({ ended: 'withdrawn' })).toBe('ended');
  });

  it('gives no time to an office that took the claim on after the decision', () => {
    const x = m({
      office: 'DRV Nord',
      changes: [moved('2026-06-01', 'DRV Nord', 'DRV Bund')],
      decisions: [decided('2026-04-10')],
    });
    expect(x.offices.map((o) => o.office)).toEqual(['bund']);
  });

  it('keeps the first posting and its rejection after a second application', () => {
    const x = m({
      filings: ['2026-01-10', '2026-08-01'],
      decisions: [{ ...decided('2026-03-01'), answered: true }],
      complaints: [sent('2026-11-01')],
    });
    expect(x.handling).toMatchObject({ filedOn: '2026-01-10', days: 50 });
    // The old rejection does not answer the new complaint.
    expect(x.complaint).toMatchObject({ state: 'open', days: null });
  });

  it('shows 90 and 180 days only for claims that old', () => {
    const f = row([
      m({ decisions: [decided('2026-04-10')] }),
      m({ decisions: [decided('2026-04-11')] }),
      m({}),
      m({ filings: ['2026-12-01'], decisions: [decided('2026-12-20')] }),
    ]).handling;
    expect(f.windows).toEqual([
      { days: 90, within: 1, mature: 3, undated: 0, pending: 1 },
      { days: 180, within: 2, mature: 3, undated: 0, pending: 1 },
    ]);
    expect(f.medianDays).toBe(90);
  });
});

describe('complaints', () => {
  it('uses the example of the handover: 5 of 8, two pending', () => {
    const old = (day: string | null) =>
      m({
        complaints: [sent('2026-10-01', 'DRV Bund')],
        decisions: day ? [decided(day)] : [],
      });
    const f = row([
      ...['10-02', '10-05', '10-10', '10-14', '10-15'].map((d) =>
        old(`2026-${d}`)
      ),
      old('2026-10-16'),
      old(null),
      old(null),
      m({ complaints: [sent('2026-12-18')] }),
      m({
        complaints: [sent('2026-12-20')],
        decisions: [decided('2026-12-22')],
      }),
    ]).complaints;
    expect(f.windows[0]).toEqual({
      days: 14,
      within: 5,
      mature: 8,
      undated: 0,
      pending: 2,
    });
  });

  it('is mature on the 14th day', () => {
    const at = (day: string) => m({ complaints: [sent(day)] }).complaint!;
    expect(LISTS.mature_14(at('2026-12-17'), TODAY)).toBe(true);
    expect(LISTS.mature_14(at('2026-12-18'), TODAY)).toBe(false);
  });

  it('leaves a decision without a date out of the share and counts it apart', () => {
    const f = row([
      m({ complaints: [sent('2026-06-01')], decisions: [decided(null)] }),
    ]).complaints;
    expect(f.windows[0]).toMatchObject({
      within: 0,
      mature: 0,
      undated: 1,
      pending: 0,
    });
    expect(f.states).toMatchObject({ missing_date: 1, open: 0 });
  });

  const transfer = {
    office: 'DRV Rheinland',
    changes: [moved('2026-07-01', 'DRV Rheinland', 'DRV Bund')],
    decisions: [decided('2026-09-01')],
  };

  it('stays with the office it was sent to before a transfer', () => {
    const x = m({ ...transfer, complaints: [sent('2026-06-01', 'DRV Bund')] });
    const bund = row([x], 'bund');
    expect(bund.complaints).toMatchObject({
      total: 1,
      dispatches: 1,
      moved: 1,
      medianDays: null,
      states: { transferred: 1, decided: 0 },
    });
    expect(bund.complaints.windows[0]).toMatchObject({ mature: 0, pending: 0 });
    expect(bund.handling.total).toBe(1);
    expect(row([x], 'rheinland')).toMatchObject({
      handling: { total: 1 },
      complaints: { total: 0 },
    });
    // Overall the transfer resolves nothing: the decision does.
    expect(row([x]).complaints).toMatchObject({
      total: 1,
      moved: 1,
      medianDays: 92,
      states: { decided: 1 },
    });
  });

  it('belongs to the new office when it was sent after the transfer', () => {
    const x = m({ ...transfer, complaints: [sent('2026-08-01')] });
    expect(row([x], 'bund').complaints.total).toBe(0);
    expect(row([x], 'rheinland').complaints).toMatchObject({
      total: 1,
      medianDays: 31,
    });
  });

  it('starts with the first complaint per office, and overall with the first of all', () => {
    const x = m({
      ...transfer,
      complaints: [
        sent('2026-08-20', 'DRV Rheinland'),
        sent('2026-06-01', 'DRV Bund'),
        sent('2026-08-01', 'DRV Rheinland'),
        // The same one, sent twice.
        sent('2026-08-01', 'Deutsche Rentenversicherung Rheinland'),
      ],
    });
    expect(row([x], 'rheinland').complaints).toMatchObject({
      total: 1,
      dispatches: 2,
      repeat: 1,
      medianDays: 31,
    });
    expect(row([x], 'bund').complaints).toMatchObject({
      dispatches: 1,
      repeat: 0,
    });
    expect(row([x]).complaints).toMatchObject({
      total: 1,
      dispatches: 3,
      repeat: 1,
      medianDays: 92,
    });
  });

  it('does not take a decision from before the complaint', () => {
    expect(
      m({
        decisions: [decided('2026-05-01')],
        complaints: [sent('2026-05-04')],
      }).complaint
    ).toMatchObject({ state: 'inconsistent_date', days: null });
  });

  it('lets no later letter date the first one after the complaint', () => {
    const letters = [
      decided(null, null, '2026-04-05'),
      decided('2026-09-01', null, '2026-09-03'),
    ];
    const at = (day: string) =>
      m({ decisions: letters, complaints: [sent(day)] }).complaint;
    expect(at('2026-03-15')).toMatchObject({
      state: 'missing_date',
      days: null,
    });
    // Sent after the undated one: the next letter is the answer.
    expect(at('2026-08-22')).toMatchObject({ state: 'decided', days: 10 });
  });

  it('runs on into the next application when the first was not decided', () => {
    const x = (over: Partial<ClaimFacts>) =>
      m({
        filings: ['2026-01-10', '2026-08-01'],
        complaints: [sent('2026-06-01')],
        ...over,
      });
    expect(x({})).toMatchObject({
      handling: { state: 'open' },
      complaint: { state: 'open' },
    });
    expect(x({ decisions: [decided('2026-09-09')] })).toMatchObject({
      handling: { state: 'decided', days: 242 },
      complaint: { state: 'decided', days: 100 },
    });
  });

  it('counts an office that got a complaint as one that had the claim', () => {
    const x = m({ complaints: [sent('2026-06-01', 'DRV Hessen')] });
    expect(row([x], 'hessen')).toMatchObject({
      handling: { total: 1 },
      complaints: { total: 1 },
    });
    expect(x.gaps).toEqual(['complaint_other_office']);
  });
});

describe('gaps and lists', () => {
  it('names what the records cannot say', () => {
    expect(m({ office: null }).gaps).toEqual(['office_unknown']);
    expect(m({ decisions: [decided('2026-04-01', 'DRV Nord')] }).gaps).toEqual([
      'decision_other_office',
    ]);
    expect(m({ decisions: [decided('2026-04-01', 'DRV Bund')] }).gaps).toEqual(
      []
    );
    expect(m({ complaints: [sent('2025-12-01')] })).toMatchObject({
      complaint: null,
      gaps: ['early_complaint'],
    });
    expect(
      m({
        changes: [moved('2026-01-05', 'DRV Bund', 'DRV Nord')],
        moveReported: true,
        unconfirmedDecision: true,
      }).gaps
    ).toEqual(['move_reported', 'early_transfer', 'decision_unconfirmed']);
  });

  it('has a median for an even number of claims', () => {
    expect(median([])).toBeNull();
    expect(median([10, 1, 4])).toBe(4);
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });

  it('counts every claim in exactly one state', () => {
    const claims = [
      m({}),
      m({ ended: 'closed' }),
      m({
        decisions: [decided('2026-04-01')],
        complaints: [sent('2026-03-01')],
      }),
    ];
    for (const kind of ['handling', 'complaints'] as const) {
      const rows = entriesOf(claims, kind, null);
      const f = figuresOf(rows, COMPLAINT_WINDOWS, TODAY);
      expect(Object.values(f.states).reduce((a, b) => a + b, 0)).toBe(
        rows.length
      );
    }
  });
});
