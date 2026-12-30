/** The Tasks card's rules; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  changeFormState,
  changeFrom,
  describeEvent,
  newTaskInput,
  reasonField,
  taskButtons,
} from '../../../../apps/admin/lib/staff-task-rules';

const none = {
  assign: false,
  change: false,
  close: false,
  reopen: false,
  raise: false,
  lower: false,
  edit: false,
};
const task = (over: object = {}) =>
  ({
    owner: null,
    priority: 'normal',
    title: 'Call',
    detail: null,
    dueDate: '2027-01-12',
    hardDeadline: null,
    allowed: none,
    ...over,
  }) as any;
const labels = (over: object, hardDeadline: string | null = null) =>
  taskButtons(task({ allowed: { ...none, ...over }, hardDeadline })).map(
    (b) => b.label
  );

describe('buttons', () => {
  it('shows only what the server allows', () => {
    expect(labels({})).toEqual([]);
    expect(labels({ raise: true })).toEqual(['Mark as urgent']);
    expect(labels({ lower: true, edit: true })).toEqual([
      'Set to normal priority',
      'Edit text',
    ]);
    expect(labels({ change: true })).toEqual([
      'Change due date',
      'Add formal deadline',
    ]);
    expect(labels({ change: true }, '2027-02-01')).toContain(
      'Change formal deadline'
    );
    expect(labels({ reopen: true })).toEqual(['Reopen']);
  });
});

describe('forms', () => {
  it('asks for a reason where the server does', () => {
    const owned = task({ owner: { id: 'a' } });
    expect(reasonField(task(), 'assign')?.required).toBe(false);
    expect(reasonField(owned, 'assign')?.required).toBe(true);
    expect(reasonField(owned, 'hard-deadline')?.required).toBe(true);
    expect(reasonField(owned, 'priority')).toEqual({
      label: 'Reason (optional)',
      required: false,
    });
    expect(reasonField(owned, 'close')?.label).toBe('Result');
    expect(reasonField(owned, 'edit')).toBeNull();
  });

  it('gives a call up by hand with a reason, never as done', () => {
    const phone = task({
      type: 'pension_office_call',
      allowed: { ...none, close: true },
    });
    expect(taskButtons(phone).map((b) => b.label)).toEqual(['Not needed']);
    expect(reasonField(phone, 'close')).toEqual({
      label: 'Reason',
      required: true,
    });
    expect(changeFormState(phone).outcome).toBe('cancelled');
    expect(changeFormState(task()).outcome).toBe('done');
  });

  it('sends what was entered', () => {
    const t = task({ owner: { id: 'a' }, priority: 'urgent' });
    const form = { ...changeFormState(t), text: ' why ' };
    expect(changeFrom(t, 'priority', form)).toEqual({
      action: 'priority',
      priority: 'normal',
      reason: 'why',
    });
    expect(changeFrom(task(), 'priority', form)).toMatchObject({
      priority: 'urgent',
    });
    expect(changeFrom(t, 'hard-deadline', form)).toEqual({
      action: 'hard-deadline',
      hardDeadline: null,
      reason: 'why',
    });
    expect(changeFrom(t, 'edit', { ...form, title: ' New ' })).toEqual({
      action: 'edit',
      title: 'New',
      detail: null,
    });
    expect(changeFrom(t, 'assign', form)).toEqual({
      action: 'assign',
      ownerId: 'a',
      reason: 'why',
      expectedOwnerId: 'a',
    });
  });

  it('sends empty fields of a new task as none', () => {
    const form = {
      type: 'general' as const,
      title: ' x ',
      detail: ' ',
      ownerId: '',
      dueDate: '2027-01-12',
      hardDeadline: '',
      priority: 'normal' as const,
    };
    expect(newTaskInput(form, 'c', 'r')).toEqual({
      ...form,
      title: 'x',
      detail: null,
      ownerId: null,
      hardDeadline: null,
      claimId: 'c',
      requestId: 'r',
    });
    expect(
      newTaskInput({ ...form, hardDeadline: '2027-02-01' }, 'c', 'r')
        .hardDeadline
    ).toBe('2027-02-01');
  });
});

describe('history', () => {
  const line = (action: string, from: string | null, to: string | null) =>
    describeEvent({ action, from, to } as any, (d) => `<${d}>`);
  it('says what changed', () => {
    expect(line('hard_deadline_changed', null, 'b')).toBe(
      'Formal deadline set to <b>'
    );
    expect(line('hard_deadline_changed', 'a', 'b')).toBe(
      'Formal deadline moved from <a> to <b>'
    );
    expect(line('hard_deadline_changed', 'a', null)).toBe(
      'Formal deadline <a> removed'
    );
    expect(line('answer_corrected', null, null)).toBe(
      'The answer was corrected'
    );
    expect(line('title_changed', 'A', 'B')).toBe(
      'Title changed from "A" to "B"'
    );
    expect(line('detail_changed', null, 'B')).toBe('Details added: "B"');
    expect(line('unassigned', 'Mei', null)).toBe(
      'Taken from Mei, now unassigned'
    );
    expect(line('overdue_alerted', null, 'Mei')).toBe('Overdue, shown to Mei');
    expect(line('overdue_alerted', null, null)).toBe(
      'Overdue, shown to the managers'
    );
    expect(line('closed', 'open', 'cancelled')).toBe(
      'Closed, not needed any more'
    );
  });
});
