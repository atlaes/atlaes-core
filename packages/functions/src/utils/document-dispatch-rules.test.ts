/** The rules of the card "Forwarded to the pension office" (apps/admin). */
import { describe, expect, it } from 'vitest';
import {
  ACCESS_CODE_YEARS,
  accessCodeRange,
  accessCodeWarning,
  candidateNote,
  dispatchInput,
  mailLine,
  mayForward,
  takenBackMessage,
  newForm,
  officeDates,
  toggle,
  type DispatchForm,
} from '../../../../apps/admin/lib/document-dispatch-rules';
import { ACCESS_CODE_YEARS as SERVER_YEARS } from '../services/document-dispatches/rules';
import type { DispatchCandidate } from '../../../../apps/admin/lib/document-dispatches-api';

const thing = (over: Partial<DispatchCandidate>): DispatchCandidate => ({
  source: 'client_file',
  id: 'f1',
  documentId: 'd1',
  requestId: 'r1',
  requestText: 'Birth certificates',
  fileName: 'a.pdf',
  fileType: 'application/pdf',
  answer: null,
  label: 'birth certificate',
  receivedOn: '2027-01-02',
  sentOn: [],
  ...over,
});
const sent = thing({ id: 'f2', sentOn: ['2027-01-03'] });
const page = {
  candidates: [thing({}), sent, thing({ id: 'f3', requestId: 'r2' })],
  pensionOffice: 'DRV Nord',
  people: [{ id: 'u1', name: 'A' }],
  letters: [{ id: 'l1', label: 'Request', receivedOn: '2027-01-03' }],
  firstDay: '2026-12-01',
  officeAction: { id: 'a1', label: 'Send it', dueDate: '2027-01-09' },
};
const today = '2027-01-05';
const filled = (over: Partial<DispatchForm> = {}): DispatchForm => ({
  ...newForm('k1', page, { requestId: 'r1', userId: 'u1' }),
  forwardedOn: '2027-01-04',
  channel: 'portal',
  proofs: [{ documentId: 'p1', fileName: 'S8003.pdf' }],
  ...over,
});

describe('the form', () => {
  it('starts with what the request returned and was not sent', () => {
    expect(filled().chosen).toEqual({ 'client_file:f1': 'birth certificate' });
    expect(newForm('k', page).chosen).toEqual({});
    // Nothing is guessed: the day and the way are asked for.
    expect(newForm('k', page)).toMatchObject({
      forwardedOn: '',
      channel: '',
      submittedBy: '',
      officeActionDone: false,
    });
  });

  it('keeps its key, so that a retry is the same dispatch', () => {
    const first = dispatchInput(filled(), page, today);
    expect(first).toMatchObject({
      input: {
        key: 'k1',
        items: [
          { source: 'client_file', id: 'f1', label: 'birth certificate' },
        ],
        proofIds: ['p1'],
        officeActionId: null,
      },
    });
    expect(dispatchInput(filled(), page, today)).toEqual(first);
    expect(
      dispatchInput(filled({ officeActionDone: true }), page, today)
    ).toMatchObject({ input: { officeActionId: 'a1' } });
  });

  it('says what is missing', () => {
    for (const over of [
      { proofs: [] },
      { chosen: {} },
      { chosen: { 'client_file:f1': ' ' } },
      { chosen: { 'client_file:f1': '[x]' } },
      { forwardedOn: '' },
      { accessCodeExpiresOn: '0026-01-05' },
      { accessCodeExpiresOn: '9999-12-31' },
      { forwardedOn: '2027-01-06' },
      { forwardedOn: '2026-11-30' },
      { forwardedOn: '2027-01-02', letterId: 'l1' },
      { channel: '' as const },
      { pensionOffice: ' ' },
      { submittedBy: '' },
    ])
      expect(
        dispatchInput(filled(over), page, today),
        JSON.stringify(over)
      ).toHaveProperty('missing');
  });

  it('asks before something is sent a second time', () => {
    const form = toggle(filled(), sent);
    expect(dispatchInput(form, page, today)).toHaveProperty('missing');
    expect(
      dispatchInput({ ...form, sentAgain: true }, page, today)
    ).toMatchObject({ input: { sentAgain: true } });
    expect(toggle(form, sent).chosen).toEqual(filled().chosen);
  });
});

it('takes the letter of a link only when it is of this claim', () => {
  expect(newForm('k', page, { letterId: 'l1' }).letterId).toBe('l1');
  expect(newForm('k', page, { letterId: 'l2' }).letterId).toBeNull();
  expect(newForm('k', page).letterId).toBeNull();
});

it('says what is open again', () => {
  const text = (
    requests: number,
    officeStep: 'reopened' | 'covered' | 'changed' | null,
    clientWasTold = false
  ) => takenBackMessage({ clientWasTold, reopened: { requests, officeStep } });
  expect(text(0, null)).toBe('Taken back.');
  expect(text(1, 'reopened')).toContain('The request is open for staff again.');
  expect(text(1, 'reopened')).toContain('step with the office is open again');
  expect(text(0, 'covered')).toContain('stays closed');
  expect(text(0, 'changed', true)).toMatch(/another step.*write to them/);
});

it('a document without a name has to be named', () => {
  const unnamed = { ...page, candidates: [thing({ label: '' })] };
  const form = {
    ...filled(),
    chosen: newForm('k', unnamed, { requestId: 'r1' }).chosen,
  };
  expect(form.chosen).toEqual({ 'client_file:f1': '' });
  expect(dispatchInput(form, unnamed, today)).toEqual({
    missing: 'Say in plain English what each document is.',
  });
});

it('the access code has its own date, and only warns', () => {
  expect(ACCESS_CODE_YEARS).toEqual(SERVER_YEARS);
  expect(accessCodeRange(today)).toEqual({
    min: '2020-01-01',
    max: '2037-12-31',
  });
  const late = filled({ accessCodeExpiresOn: '2027-01-03' });
  expect(dispatchInput(late, page, today)).toMatchObject({
    input: { accessCodeExpiresOn: '2027-01-03', forwardedOn: '2027-01-04' },
  });
  expect(dispatchInput(filled(), page, today)).toMatchObject({
    input: { accessCodeExpiresOn: null },
  });
  expect(accessCodeWarning('2027-01-04', '2027-01-03')).toContain('expired');
  expect(accessCodeWarning('2027-01-04', '2027-01-04')).toBeNull();
  expect(accessCodeWarning('2027-01-04', null)).toBeNull();
  expect(accessCodeWarning('', '2027-01-03')).toBeNull();
  const show = (replyDue: string | null, accessCodeExpiresOn: string | null) =>
    officeDates({ replyDue, accessCodeExpiresOn }, (d) => d!);
  expect(show('2027-01-09', '2027-01-03')).toBe(
    'Reply deadline 2027-01-09 · Portal access code expires on 2027-01-03'
  );
  expect(show(null, null)).toBe('');
});

it('says where each thing stands', () => {
  expect(candidateNote(sent, (v) => v ?? '')).toBe(
    'Birth certificates · from the client 2027-01-02 · forwarded 2027-01-03'
  );
  const text = (draftStatus: string | null) =>
    mailLine({ draftStatus, voidedAt: null }).text;
  expect(text('open')).toContain('draft');
  expect(text('sent')).toBe('Client told');
  expect(text('cancelled')).toBe('No e-mail to the client');
  expect(text(null)).toBe('No e-mail to the client');
});

it('offers it where something came back for an office', () => {
  const files = [{ removed: false }] as any;
  expect(mayForward({ kind: 'drv_request', files, history: [] })).toBe(true);
  expect(mayForward({ kind: 'correction', files, history: [] })).toBe(false);
  expect(mayForward({ kind: 'evidence', files: [], history: [] })).toBe(false);
});
