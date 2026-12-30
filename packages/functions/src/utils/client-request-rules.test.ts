/** The rules of the card "Requests to the client" (apps/admin). */
import { describe, expect, it } from 'vitest';
import {
  askInput,
  changeOf,
  dateLine,
  emptyItem,
  eventLine,
  mailStart,
  mayMakeCurrent,
  requestGroups,
  type AskForm,
} from '../../../../apps/admin/lib/client-request-rules';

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
      formDocumentId: null,
      message: null,
    });
    expect(
      askInput(form({ items: [...form().items, emptyItem()] }))
    ).toBeNull();
    expect(askInput(form({ items: [] }))).toBeNull();
    expect(askInput(form({ mail: { subject: 'Hi', body: ' ' } }))).toBeNull();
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
