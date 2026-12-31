/** The rules of the card "Requests to the client" (apps/admin). */
import { describe, expect, it } from 'vitest';
import {
  askInput,
  changeOf,
  dateLine,
  emptyItem,
  eventLine,
  filesToCheck,
  lateDateText,
  mailNote,
  mailStart,
  mayMakeCurrent,
  mayRemoveFile,
  requestGroups,
  type AskForm,
} from '../../../../apps/admin/lib/client-request-rules';

import {
  clientDateTooLate,
  latestClientDate,
} from '../services/client-requests/rules';

const day = (v: string | null) => v ?? '';
const form = (over: Partial<AskForm> = {}): AskForm => ({
  items: [{ ...emptyItem(), text: ' Your payslip ' }],
  dueDate: '',
  officeDeadline: '',
  form: null,
  mail: null,
  ...over,
});

describe('asking', () => {
  it('needs a text for each item, and a whole e-mail or none', () => {
    expect(askInput(form())).toEqual({
      items: [
        {
          text: 'Your payslip',
          accepts: 'files',
          documentRole: null,
          part: null,
        },
      ],
      dueDate: null,
      officeDeadline: null,
      letterId: null,
      formDocumentId: null,
      message: null,
    });
    expect(
      askInput(form({ items: [...form().items, emptyItem()] }))
    ).toBeNull();
    expect(askInput(form({ items: [] }))).toBeNull();
    expect(askInput(form({ mail: { subject: 'Hi', body: ' ' } }))).toBeNull();
  });

  it('keeps the letter it is asked for', () => {
    expect(askInput(form({ letterId: 'l1' }))!.letterId).toBe('l1');
  });

  it('says when a second e-mail was not sent, and why one failed', () => {
    const none = { emailed: false, emailProblems: [] };
    expect(mailNote({ emailed: true }, true)).toMatch(/was e-mailed/);
    expect(mailNote({ ...none, emailedBefore: true }, true)).toMatch(
      /No second e-mail/
    );
    expect(
      mailNote({ emailed: false, emailProblems: ['No address'] }, true)
    ).toContain('not sent: No address');
    expect(mailNote(none, false)).toBe('Saved. No e-mail was sent.');
  });

  it('sends a page only with the document it belongs to', () => {
    const part = (documentRole: string) =>
      askInput(
        form({
          items: [{ ...emptyItem(), text: 'x', documentRole, part: 'Page 2' }],
        })
      )!.items[0].part;
    expect(part('passport')).toBe('Page 2');
    expect(part('')).toBeNull();
  });

  it('starts the e-mail with what is asked', () => {
    const items = ['Payslip', 'Contract'].map((text) => ({
      ...emptyItem(),
      text,
    }));
    expect(mailStart({ items, dueDate: '2027-01-08' }, 'The team', day)).toBe(
      '1. Payslip\n\n2. Contract\n\nPlease answer in your account by 2027-01-08.\n\nThe team'
    );
  });
});

describe('a request', () => {
  it('one wrong file can be taken out, not the last one', () => {
    const f = (documentId: string, over = {}) => ({
      documentId,
      fileName: documentId,
      fileType: 'application/pdf',
      round: 2,
      at: null,
      removed: false,
      ...over,
    });
    const r = (files: ReturnType<typeof f>[]) => ({
      state: 'received' as const,
      round: 2,
      files,
    });
    const two = r([f('old', { round: 1 }), f('a'), f('b')]);
    expect(filesToCheck(two).map((x) => x.documentId)).toEqual(['a', 'b']);
    expect(mayRemoveFile(two)).toBe(true);
    expect(mayRemoveFile({ ...two, state: 'open' })).toBe(false);
    expect(mayRemoveFile(r([f('a'), f('b', { removed: true })]))).toBe(false);
    expect(
      changeOf({
        kind: 'remove',
        text: ' Wrong ',
        documentId: 'a',
        fileName: 'a',
      })
    ).toEqual({
      action: 'remove',
      documentId: 'a',
      body: { reason: 'Wrong' },
    });
  });

  it('shows both dates, and the pause', () => {
    expect(
      dateLine(
        {
          dueDate: '2027-01-04',
          officeDeadline: '2027-01-15',
          expectedDate: '2027-01-20',
          remindersPaused: true,
        },
        day
      )
    ).toBe(
      'Client’s date 2027-01-04 · Office deadline 2027-01-15 · Client expects 2027-01-20 (reminders paused until then)'
    );
  });

  it('what is to be checked comes first', () => {
    const rows = (['open', 'closed', 'received', 'accepted'] as const).map(
      (state) => ({ state })
    );
    const { active, done } = requestGroups(rows);
    expect(active.map((r) => r.state)).toEqual(['received', 'open']);
    expect(done.map((r) => r.state)).toEqual(['closed', 'accepted']);
  });

  it('offers to use the files only where the upload did not', () => {
    const file = { round: 2 } as never;
    const r = {
      state: 'received' as const,
      kind: 'correction' as const,
      documentRole: 'passport',
      part: 'Page 2',
      round: 2,
      files: [file],
    };
    expect(mayMakeCurrent(r)).toBe(true);
    expect(mayMakeCurrent({ ...r, part: null })).toBe(false);
    expect(mayMakeCurrent({ ...r, part: null, kind: 'evidence' })).toBe(true);
    expect(mayMakeCurrent({ ...r, documentRole: null })).toBe(false);
    expect(mayMakeCurrent({ ...r, state: 'open' })).toBe(false);
    // Files of the round before do not count.
    expect(mayMakeCurrent({ ...r, round: 3 })).toBe(false);
  });

  it('needs a reason for everything but accepting', () => {
    expect(
      changeOf({ kind: 'accept', text: '', makeCurrent: false })
    ).toMatchObject({ action: 'accept' });
    expect(changeOf({ kind: 'close', text: ' ' })).toBeNull();
    expect(
      changeOf({ kind: 'reopen', text: '', part: '', dueDate: '' })
    ).toBeNull();
    expect(
      changeOf({ kind: 'dates', text: '', dueDate: '', officeDeadline: '' })
    ).toBeNull();
    expect(changeOf({ kind: 'help', text: '' })).toBeNull();
    expect(changeOf({ kind: 'more_time', text: 'Called' })).toEqual({
      action: 'settle',
      body: { what: 'more_time', note: 'Called' },
    });
  });

  it('says in the history who did what', () => {
    expect(
      eventLine(
        {
          action: 'uploaded',
          by: null,
          byClient: true,
          details: { fileName: 'a.pdf' },
          at: '2027-01-02',
        },
        day
      )
    ).toBe('2027-01-02 · Sent a file: a.pdf (client)');
    expect(
      eventLine(
        {
          action: 'more_time',
          by: null,
          byClient: true,
          details: { expectedDate: '2027-01-20' },
          at: '2027-01-02',
        },
        day
      )
    ).toContain('until 2027-01-20');
  });
});

it('asking again: the office deadline only when the form has it', () => {
  const form = {
    kind: 'reopen',
    text: 'Page 2',
    part: '',
    dueDate: '',
  } as const;
  const body = (over: object) => changeOf({ ...form, ...over })!.body;
  expect(body({})).not.toHaveProperty('officeDeadline');
  expect(body({ officeDeadline: '' })).toHaveProperty('officeDeadline', null);
  expect(body({ officeDeadline: '2027-02-01' })).toHaveProperty(
    'officeDeadline',
    '2027-02-01'
  );
});

describe('the client’s date and the office deadline', () => {
  const r = {
    state: 'open' as const,
    dueDate: '2027-01-15',
    officeDeadline: '2027-01-12',
  };

  it('may be the deadline itself, not later', () => {
    expect(latestClientDate('2027-01-12')).toBe('2027-01-12');
    expect(latestClientDate(null)).toBeNull();
    expect(clientDateTooLate(r)).toBe(true);
    expect(clientDateTooLate({ ...r, dueDate: '2027-01-12' })).toBe(false);
    expect(clientDateTooLate({ ...r, dueDate: null })).toBe(false);
    expect(clientDateTooLate({ ...r, officeDeadline: null })).toBe(false);
    expect(clientDateTooLate({ ...r, state: 'received' })).toBe(false);
  });

  it('says what to do, and that nothing was sent', () => {
    const text = lateDateText(r, day);
    expect(text).toContain('2027-01-15');
    expect(text).toContain('2027-01-12');
    expect(text).toContain('Nothing was sent');
  });
});
