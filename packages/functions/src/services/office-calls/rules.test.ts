import { describe, expect, it } from 'vitest';
import { caseDates, elapsedOf } from './dates';
import { contactFromLetter } from './letter-contact';
import { findOffice, officeKey } from './offices';
import {
  suggestFollowUp,
  workingDaysBefore,
  type SuggestInput,
} from './suggest';

describe('share of the six months', () => {
  it('is 17, 33, 50, 67, 83, 100, 117 % after months 1 to 7', () => {
    const posted = '2026-08-31';
    const days = [
      '2026-09-30',
      '2026-10-31',
      '2026-11-30',
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
    ];
    expect(days.map((d) => elapsedOf(posted, d)!.percent)).toEqual([
      17, 33, 50, 67, 83, 100, 117,
    ]);
    expect(elapsedOf(posted, posted)).toMatchObject({
      months: 0,
      percent: 0,
      sixMonthsOn: '2027-02-28',
    });
  });

  it('grows within a month and needs a posting date', () => {
    expect(elapsedOf('2026-10-01', '2026-10-16')).toMatchObject({
      months: 0,
      percent: 8,
    });
    expect(elapsedOf(null, '2026-10-16')).toBeNull();
  });
});

describe('all dates together', () => {
  const base = {
    today: '2027-01-04',
    calls: [
      {
        label: 'Call about the documents',
        dueDate: '2027-01-08',
        time: '10:00',
        agreed: true,
        owner: 'Caller',
        reason: null,
      },
    ],
    promise: { dueDate: '2027-01-15', owner: 'Case team', lastSent: null },
    clientTask: { text: 'Birth certificate', dueDate: '2027-01-12' },
    deadlines: [],
  };

  it('keeps each with its owner and its own end', () => {
    const dates = caseDates(base);
    expect(dates.map((d) => [d.kind, d.dueDate, d.owner])).toEqual([
      ['office_call', '2027-01-08', 'Caller'],
      ['client_reply', '2027-01-12', 'Client'],
      ['client_update', '2027-01-15', 'Case team'],
    ]);
    expect(new Set(dates.map((d) => d.endsWhen)).size).toBe(3);
  });

  it('a late client answer is amber, a formal deadline alone is red', () => {
    const level = (over: object, kind: string) =>
      caseDates({ ...base, ...over }).find((d) => d.kind === kind)!.level;
    expect(level({}, 'client_reply')).toBe('amber');
    expect(
      level(
        { clientTask: { text: 'x', dueDate: '2027-01-08' } },
        'client_reply'
      )
    ).toBe('normal');
    const late = caseDates({ ...base, today: '2027-02-01' });
    expect(late.every((d) => d.overdue && d.level !== 'red')).toBe(true);
    expect(
      level(
        {
          deadlines: [
            {
              label: 'Objection',
              dueDate: '2027-01-20',
              owner: null,
              evidence: 'Letter',
            },
          ],
        },
        'formal_deadline'
      )
    ).toBe('red');
  });
});

describe('suggested follow-up', () => {
  const base: SuggestInput = {
    reached: true,
    contactDate: '2026-12-22',
    today: '2026-12-22',
    otherCall: null,
    scheduled: null,
    submissionDate: '2026-06-01',
    promised: null,
    decisionMissing: false,
    closures: new Set(),
    failedBefore: 0,
    rules: {
      retryWorkingDays: 2,
      daysBeforeClientUpdate: 3,
      failedCallsBeforeLetter: 3,
    },
  };
  const date = (over: Partial<SuggestInput>) =>
    suggestFollowUp({ ...base, ...over }).dueDate;

  it('no answer: two Berlin working days later, over the holidays', () => {
    expect(date({ reached: false })).toBe('2026-12-24');
    // 25 and 26 December and the weekend do not count.
    expect(date({ reached: false, contactDate: '2026-12-23' })).toBe(
      '2026-12-28'
    );
    expect(
      date({
        reached: false,
        contactDate: '2026-12-23',
        closures: new Set(['2026-12-28']),
      })
    ).toBe('2026-12-29');
  });

  it('an attempt entered late is not planned into the past', () => {
    expect(date({ reached: false, contactDate: '2026-12-10' })).toBe(
      '2026-12-23'
    );
  });

  it('leaves another planned call and the schedule alone', () => {
    expect(
      suggestFollowUp({
        ...base,
        otherCall: '2027-01-11',
        scheduled: { label: 'x', dueDate: '2027-02-01' },
      })
    ).toMatchObject({ kind: 'other_call', dueDate: null });
    expect(
      suggestFollowUp({
        ...base,
        scheduled: { label: 'Three months', dueDate: '2027-02-01' },
      })
    ).toMatchObject({ kind: 'schedule', dueDate: null });
  });

  it('comes three working days before a later client update', () => {
    // Promised 4 Jan, more than six months: the one after it is 18 Jan.
    expect(date({ promised: '2027-01-04' })).toBe('2027-01-13');
    expect(suggestFollowUp(base)).toMatchObject({ kind: 'none' });
  });

  it('stays within the last day the person may save', () => {
    // Without a limit 13 January; the 9th is a Saturday.
    const promised = '2027-01-04';
    expect(date({ promised, latest: '2027-01-11' })).toBe('2027-01-11');
    expect(date({ promised, latest: '2027-01-09' })).toBe('2027-01-08');
    expect(date({ promised, latest: '2027-01-20' })).toBe('2027-01-13');
    expect(date({ promised, latest: null })).toBe('2027-01-13');
  });

  it('counts working days backwards', () => {
    expect(workingDaysBefore('2027-01-18', 3, new Set())).toBe('2027-01-13');
    expect(workingDaysBefore('2027-01-17', 0, new Set())).toBe('2027-01-15');
  });
});

describe('contact in a letter', () => {
  it('reads the clerk, the direct line and the extension', () => {
    expect(
      contactFromLetter(
        'Deutsche Rentenversicherung Nord\nAuskunft erteilt: Frau Beispiel\nTelefon 0451 000-12345\nDurchwahl: 12345\nDatum 04.01.2027'
      )
    ).toEqual({
      name: 'Frau Beispiel',
      directLine: '0451 000-12345',
      extension: '12345',
    });
    expect(
      contactFromLetter('Ansprechpartner/in:\nHerr Muster\nTel. 030 000 4711')
    ).toMatchObject({ name: 'Herr Muster', directLine: '030 000 4711' });
  });

  it('proposes nothing without a labelled name', () => {
    expect(contactFromLetter('Telefon 0451 000-12345')).toBeNull();
    expect(contactFromLetter('Bearbeiter: Zimmer 12')).toBeNull();
    expect(contactFromLetter(null)).toBeNull();
  });
});

describe('office names', () => {
  it('match however they are written', () => {
    expect(officeKey('DRV Bayern Süd')).toBe('bayernsued');
    const list = [
      { name: 'Deutsche Rentenversicherung Bund' },
      { name: 'Deutsche Rentenversicherung Nord' },
      { name: 'Deutsche Rentenversicherung Nordbayern' },
    ];
    expect(findOffice(list, 'DRV Nord')).toBe(list[1]);
    expect(findOffice(list, 'Finanzamt Nord')).toBeNull();
    expect(findOffice(list, 'DRV')).toBeNull();
    expect(findOffice(list, null)).toBeNull();
  });
});
