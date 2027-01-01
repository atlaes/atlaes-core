/** The admin's rejection forms and the client texts (launch 92–95). */
import { describe, expect, it } from 'vitest';
import * as admin from '../../../../apps/admin/lib/rejection-rules';
import { claimTabOf } from '../../../../apps/admin/lib/claim-tabs';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import { stopText } from '../../../../apps/admin/lib/update-stops';
import * as rules from './rejections';
import {
  MESSAGE_KINDS,
  MESSAGE_TEXTS,
  NO_FEE_KINDS,
  messageKind,
  saysNothingToDo,
  writeMessage,
} from '../services/drv-rejections/texts';

const today = '2027-01-10';
const form: admin.RecordForm = {
  decisionDate: '2027-01-05',
  officeReference: ' ',
  filedOn: '2026-10-01',
  filingReference: 'AZ-1',
  reason: 'waiting_period',
  reasonNote: '',
  nextAction: 'schedule_resubmission',
  nextActionNote: '',
  ownerId: 'u1',
  nextDate: today,
  resubmitFrom: '2027-06-01',
  neededFromClient: 'left from another choice',
  approveClosing: false,
};

describe('admin forms', () => {
  it('use the labels and choices of the server', () => {
    expect(admin.REASON_LABELS).toEqual(rules.REASON_LABELS);
    expect(admin.NEXT_ACTION_LABELS).toEqual(rules.NEXT_ACTION_LABELS);
    expect(admin.ACTIONS_OF).toEqual(rules.ACTIONS_OF);
    expect(admin.DISPOSITION_LABELS).toEqual(rules.DISPOSITION_LABELS);
  });

  it('save a complete record only, without what does not belong to it', () => {
    expect(admin.recordBody(form, 1, today)).toMatchObject({
      version: 1,
      officeReference: null,
      resubmitFrom: '2027-06-01',
      neededFromClient: null,
      approveClosing: false,
    });
    const without = (over: Partial<admin.RecordForm>) =>
      admin.recordBody({ ...form, ...over }, 1, today);
    expect(without({ resubmitFrom: today })).toBeNull();
    expect(without({ ownerId: '' })).toBeNull();
    expect(without({ nextDate: '2027-01-09' })).toBeNull();
    expect(without({ filedOn: '2027-01-06' })).toBeNull();
    expect(without({ nextAction: 'request_evidence' })).toBeNull();
    const closing = {
      reason: 'previous_refund',
      nextAction: 'explain_close',
    } as const;
    expect(without(closing)).toBeNull();
    expect(without({ ...closing, approveClosing: true })).toMatchObject({
      resubmitFrom: null,
      approveClosing: true,
    });
  });

  it('want a reason, or the filing date with its proof', () => {
    const body = (over: Partial<admin.DispositionForm>) =>
      admin.dispositionBody(
        {
          disposition: 'objection_submitted',
          reason: '',
          filedOn: today,
          evidenceLetterId: '',
          hasFile: false,
          ...over,
        },
        3,
        today
      );
    expect(body({})).toBeNull();
    expect(body({ hasFile: true })).toMatchObject({ filedOn: today });
    expect(body({ evidenceLetterId: 'l1', filedOn: '2027-01-11' })).toBeNull();
    expect(body({ disposition: 'no_objection' })).toBeNull();
    expect(body({ disposition: 'under_review' })).toMatchObject({ version: 3 });
  });

  it('do not send a text nobody read again', () => {
    const m = { status: 'draft', outdated: false, otherKind: false };
    expect(admin.sendBlocked(m, false)).toBeNull();
    expect(admin.sendBlocked(m, true)).toContain('Save');
    expect(admin.sendBlocked({ ...m, outdated: true }, false)).toContain(
      'changed'
    );
  });

  it('name why the updates stopped in words, never as a code', () => {
    expect(stopText('office_rejection')).toBe(
      ': the pension office rejected the application'
    );
    expect(stopText('something_new')).toBe(': something new');
    expect(stopText(null)).toBe('');
  });

  it('are where the task leads', () => {
    expect(claimTabOf('rejection', null)).toBe('communication');
    const target = (claim: object | null) =>
      taskTarget(
        {
          type: 'objection_deadline',
          source: { type: 'drv_rejection', id: 'r1' },
          claim,
          createdByRule: null,
        } as any,
        true
      );
    expect(target({ id: 'c1' })).toMatchObject({
      path: '/claims/c1',
      hash: 'rejection',
    });
    expect(target(null)?.path).toBe('/letters');
  });
});

describe('client texts', () => {
  const facts = {
    firstName: 'Alex',
    reason: 'missing_documents' as const,
    resubmitFrom: '1 June 2027',
    promisedDate: '1 February 2027',
    objectionFiledOn: '8 January 2027',
    needed: 'A copy of your payslips',
    somethingToDo: false,
    accountUrl: 'https://example.com/account',
  };

  it('are complete once the facts are there, and marked where not', () => {
    for (const kind of MESSAGE_KINDS) {
      const m = writeMessage(kind, facts);
      expect(Object.values(m).join('\n')).not.toMatch(/[[{}]|undefined/);
      expect(m.body).toMatch(/^Hi Alex,\n\n/);
      expect(m.body).toContain('View my account: https://example.com/account');
      expect(m.body).toMatch(/Best regards,\nYour Case Management Team$/);
    }
    expect(
      writeMessage('assessment', { ...facts, promisedDate: null }).body
    ).toContain('[date]');
    expect(
      writeMessage('closed_other', { ...facts, reason: 'other' }).body
    ).toContain('[');
  });

  it('do not say "nothing to do" while something is asked', () => {
    const text = (somethingToDo: boolean) =>
      writeMessage('waiting_period', { ...facts, somethingToDo }).accountBody;
    expect(text(false)).toContain("You don't need to do anything right now.");
    expect(text(true)).not.toContain("don't need to do anything");
  });

  it('name the open request instead, also in the objection e-mail', () => {
    const body = (somethingToDo: boolean) =>
      writeMessage('objection_submitted', { ...facts, somethingToDo }).body;
    expect(saysNothingToDo(body(false))).toBe(true);
    expect(saysNothingToDo(body(true))).toBe(false);
    expect(body(true)).toContain('what we have asked you for');
  });

  it('say that there is no fee exactly where NO_FEE_KINDS has it', () => {
    for (const kind of MESSAGE_KINDS) {
      const m = writeMessage(kind, facts);
      const closing = MESSAGE_TEXTS[kind].status === 'closed';
      expect(NO_FEE_KINDS.includes(kind)).toBe(closing);
      expect(m.body.includes('no refund service fee')).toBe(closing);
      const before = kind === 'previous_refund';
      expect(m.accountBody.includes('have not received a refund')).toBe(
        closing && !before
      );
      expect(
        m.accountBody.includes(
          'There is no refund service fee to pay for this application.'
        )
      ).toBe(before);
    }
  });

  it('follow the reason, the next step and the filed objection', () => {
    const kind = (reason: any, nextAction: any, disposition: any = null) =>
      messageKind({ reason, nextAction, disposition });
    expect(kind('pension_entitlement', 'explain_close')).toBe(
      'pension_entitlement'
    );
    expect(kind('missing_documents', 'explain_close')).toBe('closed_other');
    expect(kind('missing_documents', 'request_evidence')).toBe(
      'evidence_needed'
    );
    expect(kind('other', 'refer', 'under_review')).toBe('assessment');
    expect(kind('other', 'refer', 'objection_submitted')).toBe(
      'objection_submitted'
    );
    for (const k of MESSAGE_KINDS)
      expect(MESSAGE_TEXTS[k].email).toContain('{button}');
  });
});

it('warns about an objection filed after the verified deadline', () => {
  const { lateFiling } = admin;
  const deadline = { objectionDeadline: '2026-12-10', verifiedAt: 'x' };
  expect(lateFiling('2026-12-11', deadline)).toMatch(/after the verified/);
  expect(lateFiling('2026-12-10', deadline)).toBeNull();
  expect(lateFiling('', deadline)).toBeNull();
  expect(
    lateFiling('2026-12-11', { ...deadline, verifiedAt: null })
  ).toBeNull();
});
