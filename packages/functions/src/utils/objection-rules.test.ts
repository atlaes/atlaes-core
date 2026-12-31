/** The admin's objection panel and the days behind it (launch task 98). */
import { describe, expect, it } from 'vitest';
import * as admin from '../../../../apps/admin/lib/objection-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import * as rules from './objections';

const allowed = { decide: true, review: true };
const pending = (over: object = {}): admin.ObjectionFacts => ({
  objection: {
    state: 'pending',
    agreement: null,
    review: { opened: false, decision: null },
    ...over,
  },
  canStart: false,
  allowed,
});

describe('the days', () => {
  it('count the review from the filing, the updates from the last promise', () => {
    expect(rules.reviewDay('2026-08-31', 6)).toBe('2027-02-28');
    expect(rules.updateDueOn('2027-03-10', '2027-02-10', 28)).toBe(
      '2027-03-10'
    );
    // Promised before the last message: that date is history.
    expect(rules.updateDueOn('2027-02-01', '2027-02-10', 28)).toBe(
      '2027-03-10'
    );
    expect(rules.updateDueOn(null, '2027-02-10', 14)).toBe('2027-02-24');
    // Never later than the interval: a Saturday moves to the Friday.
    expect(rules.nextPromise('2027-02-13', 28)).toBe('2027-03-12');
  });
});

describe('the panel', () => {
  it('knows the choices of the backend', () => {
    expect(admin.OUTCOME_LABELS).toEqual(rules.OUTCOME_LABELS);
    expect(Object.keys(admin.REVIEW_LABELS)).toEqual([
      ...rules.REVIEW_DECISIONS,
    ]);
  });

  it('offers what fits the state and the person', () => {
    const none = { objection: null, canStart: false, allowed };
    expect(admin.objectionActions(none)).toEqual(['agreement']);
    expect(admin.objectionActions({ ...none, canStart: true })).toEqual([
      'start',
      'agreement',
    ]);
    expect(admin.objectionActions(pending())).toEqual(['outcome', 'agreement']);
    const due = pending({ review: { opened: true, decision: null } });
    expect(admin.objectionActions(due)[0]).toBe('review');
    expect(
      admin.objectionActions(
        pending({ review: { opened: true, decision: 'wait' } })
      )
    ).not.toContain('review');
    expect(admin.objectionActions(pending({ state: 'resolved' }))).toEqual([
      'reopen',
    ]);
    expect(
      admin.objectionActions({
        ...due,
        allowed: { decide: false, review: false },
      })
    ).toEqual([]);
  });

  it('says when no agreement is recorded', () => {
    expect(admin.agreementMissing(pending())).toBe(true);
    expect(admin.agreementMissing(pending({ agreement: {} }))).toBe(false);
    expect(
      admin.agreementMissing({ objection: null, canStart: false, allowed })
    ).toBe(false);
  });

  it('tells where the updates stand', () => {
    const u = {
      everyDays: 28,
      nextOn: '2027-03-10',
      draftWaits: false,
      onHold: null,
    };
    const text = (over: object) =>
      admin.updatesText({ ...u, ...over }, (d) => `<${d}>`);
    expect(text({})).toContain('<2027-03-10>, then every 28 days');
    expect(text({ nextOn: null, draftWaits: true })).toContain('A draft');
    expect(text({ onHold: 'A letter.' })).toBe('On hold. A letter.');
  });

  it('lists the drafts of the rejection card for "Client e-mails"', () => {
    const draft = {
      id: 'm1',
      label: 'The objection was submitted',
      promisedDate: '2027-03-10',
      status: 'draft',
    };
    expect(
      admin.waitingDrafts([
        { message: null },
        { message: { draft: null } },
        { message: { draft } },
      ])
    ).toEqual([
      {
        id: 'm1',
        label: draft.label,
        promisedDate: '2027-03-10',
        sending: false,
      },
    ]);
  });

  it('sends complete forms only', () => {
    const today = '2027-01-10';
    const agreed = { agreedOn: today, scope: ' Scope ', costs: 'None' };
    expect(admin.agreementBody(agreed, null, today)).toEqual({
      version: null,
      agreedOn: today,
      scope: 'Scope',
      costs: 'None',
    });
    expect(
      admin.agreementBody({ ...agreed, costs: ' ' }, null, today)
    ).toBeNull();
    expect(
      admin.agreementBody({ ...agreed, agreedOn: '2027-01-11' }, null, today)
    ).toBeNull();
    expect(admin.reviewBody({ decision: 'wait', note: ' ' }, 1)).toBeNull();
    const out = { outcome: 'upheld' as const, decidedOn: today, note: '' };
    expect(admin.outcomeBody(out, 3, '2027-01-01', today)).toMatchObject({
      version: 3,
      note: null,
    });
    expect(admin.outcomeBody(out, 3, '2027-01-11', today)).toBeNull();
    expect(
      admin.outcomeBody({ ...out, outcome: 'other' }, 3, null, today)
    ).toBeNull();
  });

  it('is where the tasks lead', () => {
    for (const type of ['senior_review', 'customer_update', 'rejection_review'])
      expect(
        taskTarget(
          {
            type,
            source: { type: 'drv_objection', id: 'o1' },
            claim: { id: 'c1' },
          } as any,
          true
        )
      ).toMatchObject({ path: '/claims/c1', hash: 'rejection' });
  });
});
