/** Admin app: lib/document-reminder-rules.ts and the task's link. */
import { describe, expect, it } from 'vitest';
import {
  dueDateBody,
  followedUpBody,
  nextText,
  requestMessages,
  requestReminder,
  sentText,
  sequenceBody,
  showReminders,
  type ReminderItem,
  type RemindersView,
} from '../../../../apps/admin/lib/document-reminder-rules';
import { documentRemindersSettingSchema } from '../services/ops-settings';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';

const date = (iso: string) => iso;
const item: ReminderItem = {
  kind: 'a1002',
  subjectKey: 'a1002',
  label: 'Certificate',
  dayZero: '2027-02-15',
  ageDays: 3,
  expectedDate: null,
  pausedUntil: null,
  helpAskedAt: null,
  helpMessage: null,
  followUp: null,
  mailable: true,
  next: { what: 'email', step: 'r2', on: '2027-03-01' },
};
const free = { onHold: false, noEmail: false };
const followUp = {
  openedAt: '2027-03-22',
  doneAt: null,
  note: null,
  againOn: null,
};

describe('reminders on the claim page', () => {
  it('says what comes next, and why nothing does', () => {
    const text = (
      over: Partial<ReminderItem>,
      view = free,
      startsOn: string | null = '2027-01-01'
    ) => nextText({ ...item, ...over }, view, startsOn, date);
    expect(text({})).toBe('Second e-mail 2027-03-01');
    expect(text({ next: { what: 'task', on: '2027-03-22' } })).toContain(
      'Follow-up task 2027-03-22'
    );
    expect(text({ next: null })).toBe('No further reminder');
    expect(text({}, free, null)).toContain('switched off');
    expect(text({}, { ...free, onHold: true })).toContain('On hold');
    expect(text({}, { ...free, noEmail: true })).toContain('No e-mails');
    expect(text({ followUp })).toBe('Follow-up task is open');
    expect(
      text({
        followUp: { ...followUp, doneAt: '2027-03-23', againOn: '2027-04-01' },
      })
    ).toContain('opens again 2027-04-01');
  });

  it('lists what was sent, oldest first', () => {
    expect(sentText([], date)).toBe('No reminder sent yet');
    expect(
      sentText(
        [
          { sentOn: '2027-03-01', variant: 'r2', confirmed: false },
          { sentOn: '2027-02-22', variant: 'r1', confirmed: true },
        ],
        date
      )
    ).toBe('Reminders sent: 2027-02-22, 2027-03-01 (not confirmed)');
  });

  it('no card while nothing is owed and nothing was sent', () => {
    const sequence = {
      kind: 'a1002',
      label: '',
      startsOn: null,
      items: [],
      messages: [],
    };
    const view = { sequences: [sequence] } as unknown as RemindersView;
    expect(showReminders(view)).toBe(false);
    expect(
      showReminders({ ...view, sequences: [{ ...sequence, items: [item] }] })
    ).toBe(true);
  });

  it('a follow-up needs a note and a later day', () => {
    expect(followedUpBody(' ', '2027-04-01', '2027-03-22')).toBeNull();
    expect(followedUpBody('Called', '2027-03-22', '2027-03-22')).toBeNull();
    expect(followedUpBody(' Called ', '2027-04-01', '2027-03-22')).toEqual({
      note: 'Called',
      againOn: '2027-04-01',
    });
  });

  it('the settings take rising whole days only', () => {
    const form = {
      days: ['7', '14', '28'] as [string, string, string],
      followUpDay: '35',
      startsOn: '',
    };
    expect(sequenceBody(form)).toEqual({
      days: [7, 14, 28],
      followUpDay: 35,
      startsOn: null,
    });
    expect(sequenceBody({ ...form, followUpDay: '28' })).toBeNull();
    expect(sequenceBody({ ...form, days: ['', '14', '28'] })).toBeNull();
    expect(sequenceBody({ ...form, days: ['1.5', '14', '28'] })).toBeNull();
  });

  it('the task opens the card', () => {
    expect(
      taskTarget(
        {
          type: 'document_follow_up',
          claim: { id: 'c1' },
          source: { type: 'client_reminder', id: 'a1002' },
        } as never,
        true
      )
    ).toEqual({
      path: '/claims/c1',
      hash: 'document-reminders',
      label: 'Open reminders',
    });
  });
});

describe('requests with a date', () => {
  const mine = {
    ...item,
    kind: 'office_request',
    subjectKey: 'request:abc:2',
  };
  const view = (startsOn: string | null): RemindersView => ({
    status: [],
    sequences: [
      {
        kind: 'office_request',
        label: 'Requests with a date',
        startsOn,
        items: [mine],
        messages: [{ sentOn: '2027-01-11', variant: 'r1', confirmed: true }],
      },
    ],
    onHold: false,
    noEmail: false,
    orderedAt: null,
    lastActivityAt: null,
    formDownload: null,
  });

  it('are shown with their request, not with the documents', () => {
    expect(showReminders(view('2027-01-01'))).toBe(false);
    expect(requestReminder(view('2027-01-01'), 'abc')).toEqual({
      item: mine,
      startsOn: '2027-01-01',
    });
    expect(requestReminder(view('2027-01-01'), 'ab')).toBeNull();
    expect(requestReminder(view(null), 'abc')).toBeNull();
    expect(requestReminder(undefined, 'abc')).toBeNull();
    expect(requestMessages(view(null))).toHaveLength(1);
  });

  it('settings: the same limits as the server', () => {
    const form = {
      windowDays: '14',
      officeWorkingDays: '5',
      firstAfterDays: '7',
      lastBeforeDays: '2',
      minSpacingDays: '3',
      shortWindowDays: '5',
      followUpAfterDays: '1',
      startsOn: '',
    };
    const accepts = (over: Partial<typeof form>) => {
      const body = dueDateBody({ ...form, ...over });
      if (body)
        expect(
          documentRemindersSettingSchema.parse({ officeRequests: body })
            .officeRequests
        ).toEqual(body);
      return !!body;
    };
    expect(accepts({})).toBe(true);
    expect(accepts({ startsOn: '2027-01-15' })).toBe(true);
    expect(accepts({ windowDays: '90', officeWorkingDays: '30' })).toBe(true);
    for (const bad of [
      { windowDays: '' },
      { windowDays: '91' },
      { followUpAfterDays: '0' },
      { firstAfterDays: '1.5' },
      { lastBeforeDays: '5' },
      { shortWindowDays: '15' },
    ])
      expect(accepts(bad)).toBe(false);
  });
});
