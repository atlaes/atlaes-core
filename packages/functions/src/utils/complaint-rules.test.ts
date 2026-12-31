/** The complaint form of the admin (launch task 69). */
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_LABELS,
  DECISION_LABELS,
  PROOF_LABELS,
  PROOF_OF_CHANNEL,
  callChoices,
  callDateOf,
  complaintStatus,
  callIsLate,
  sentBody,
  sentProblem,
  type SentForm,
} from '../../../../apps/admin/lib/complaint-rules';
import {
  emptyForm,
  missing,
  toInput,
} from '../../../../apps/admin/lib/office-calls-rules';
import {
  isReview,
  taskTarget,
} from '../../../../apps/admin/lib/staff-home-rules';
import { claimTabOf } from '../../../../apps/admin/lib/claim-tabs';
import {
  COMPLAINT_CHANNELS,
  COMPLAINT_DECISIONS,
  PROOF_KINDS,
  PROOF_OF_CHANNEL as SERVER_PROOF,
  complaintCallDue,
} from './complaints';

const today = '2026-11-19';
const form: SentForm = {
  sentOn: today,
  channel: 'portal',
  kind: 'portal_confirmation',
  hasFile: true,
  officeReference: ' ',
  callAfter: 14,
  callOn: '',
  callReason: '',
};

describe('complaint form', () => {
  it('has the lists of the server', () => {
    expect(Object.keys(DECISION_LABELS)).toEqual([...COMPLAINT_DECISIONS]);
    expect(Object.keys(CHANNEL_LABELS)).toEqual([...COMPLAINT_CHANNELS]);
    expect(Object.keys(PROOF_LABELS)).toEqual([...PROOF_KINDS]);
    expect(PROOF_OF_CHANNEL).toEqual(SERVER_PROOF);
  });

  it('needs a proof that fits', () => {
    expect(sentProblem(form, null, today)).toBeNull();
    const without = { ...form, hasFile: false };
    expect(sentProblem(without, null, today)).toContain('Upload the proof');
    expect(sentProblem(without, 'portal_confirmation', today)).toBeNull();
    expect(sentProblem(without, 'fax_report', today)).toContain('not fit');
    expect(
      sentProblem({ ...form, sentOn: '2026-11-20' }, null, today)
    ).toContain('today or earlier');
  });

  it('shows the call as the server plans it', () => {
    expect(callDateOf(form, today)).toBe('2026-12-03');
    for (const sentOn of [today, '2026-10-01'])
      expect(callDateOf({ ...form, sentOn }, today)).toBe(
        complaintCallDue(sentOn, 14, today)
      );
    expect(callChoices(14)).toEqual([14, 21, 28]);
    expect(callChoices(10)).toEqual([10, 14, 21, 28]);
  });

  it('sends a date only when it is not the one of the setting', () => {
    expect(sentBody(form, 14, today)).toEqual({
      sentOn: today,
      channel: 'portal',
      officeReference: null,
      callOn: null,
      callReason: null,
    });
    expect(sentBody({ ...form, callAfter: 21 }, 14, today).callOn).toBe(
      '2026-12-10'
    );
    const own: SentForm = { ...form, callAfter: 'date' };
    expect(sentProblem(own, null, today)).toContain('date of the call');
    expect(sentBody({ ...own, callOn: '2026-11-25' }, 14, today).callOn).toBe(
      '2026-11-25'
    );
  });

  it('a call later than staff may plan it needs a manager and a reason', () => {
    const late = { ...form, callAfter: 28 };
    const last = '2026-11-28';
    expect(callIsLate(late, 14, last, today)).toBe(true);
    // The days of the setting are fine for everybody.
    expect(callIsLate(form, 14, last, today)).toBe(false);
    expect(callIsLate(late, 28, last, today)).toBe(false);
    expect(sentProblem(late, null, today, { manager: false })).toContain(
      'ask a manager'
    );
    expect(sentProblem(late, null, today, { manager: true })).toContain(
      'reason'
    );
    const why = { ...late, callReason: ' Office closed ' };
    expect(sentProblem(why, null, today, { manager: true })).toBeNull();
    expect(sentBody(why, 14, today).callReason).toBe('Office closed');
  });

  it('says that a complaint without proof is not sent', () => {
    const c = {
      decision: 'file' as const,
      status: 'decided' as const,
      proof: null,
      call: null,
      returned: null,
    };
    expect(complaintStatus(c)).toContain('not sent');
    expect(complaintStatus({ ...c, status: 'sent', call: {} })).toBe(
      'Sent, call planned'
    );
  });
});

describe('the call after a complaint', () => {
  const call = {
    ...emptyForm(today, 'task:1'),
    reached: 'yes' as const,
    outcome: 'Spoke to the office',
  };
  it('needs a follow-up or the word that there is none', () => {
    expect(missing(call, '')).toBeNull();
    expect(missing(call, '', true)).toContain('no next step');
    expect(missing(call, '2026-12-10', true)).toBeNull();
    expect(missing({ ...call, noNextStep: true }, '', true)).toBeNull();
  });

  it('“no next step” drops the suggested date, and only when reached', () => {
    const none = { ...call, noNextStep: true };
    expect(toInput(none, '2026-12-10', 'x')).toMatchObject({
      noNextStep: true,
      next: null,
    });
    expect(
      toInput({ ...none, reached: 'no' }, '2026-12-10', 'x')
    ).toMatchObject({ noNextStep: false, next: { dueDate: '2026-12-10' } });
  });
});

it('the task for the manager opens the section on the claim', () => {
  const target = taskTarget(
    {
      type: 'complaint_decision',
      source: { type: 'complaint', id: 'c' },
      claim: { id: 'k' },
      createdByRule: null,
    } as any,
    true
  );
  expect(target).toMatchObject({ path: '/claims/k', hash: 'complaints' });
  expect(isReview({ type: 'complaint_decision' })).toBe(true);
  expect(claimTabOf('complaints', null)).toBe('communication');
});
