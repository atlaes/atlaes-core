import { describe, expect, it } from 'vitest';
import { can, type StaffRole } from './staff-roles';
import {
  STAFF_TASK_TYPES,
  mayAssign,
  mayChange,
  mayOwn,
  maySee,
  taskDueDate,
} from './staff-tasks';

const viewer = (id: string, role: StaffRole) => ({ id, role });
const task = (
  over: Partial<{
    ownerId: string | null;
    createdBy: string | null;
    type: string;
  }>
) => ({
  ownerId: 'a' as string | null,
  createdBy: null as string | null,
  type: 'general',
  ...over,
});

describe('due dates of automatic tasks', () => {
  const none = new Set<string>();

  it('counts the next Berlin working day as day one', () => {
    // Handover example: a letter received Monday is due Tuesday.
    expect(taskDueDate('drv_letter', '2027-01-11', none)).toBe('2027-01-12');
    expect(taskDueDate('application_review', '2027-01-11', none)).toBe(
      '2027-01-13'
    );
    // Friday: over the weekend. Saturday: the first day is Monday.
    expect(taskDueDate('drv_letter', '2027-01-15', none)).toBe('2027-01-18');
    expect(taskDueDate('application_review', '2027-01-16', none)).toBe(
      '2027-01-19'
    );
  });

  it('skips closed days', () => {
    const closed = new Set(['2027-01-12']);
    expect(taskDueDate('drv_letter', '2027-01-11', closed)).toBe('2027-01-13');
  });

  it('puts a payment alert on the day itself', () => {
    expect(taskDueDate('payout_alert', '2027-01-11', none)).toBe('2027-01-11');
  });
});

describe('who may do what', () => {
  it('a case manager works on own, unowned and self-created tasks', () => {
    const v = viewer('me', 'case_manager');
    expect(maySee(v, task({}))).toBe(true);
    expect(mayChange(v, task({}))).toBe(false);
    expect(mayAssign(v, task({}))).toBe(false);
    for (const t of [
      task({ ownerId: 'me' }),
      task({ ownerId: null }),
      task({ createdBy: 'me' }),
    ])
      expect(mayChange(v, t) && mayAssign(v, t)).toBe(true);
    expect(mayChange(viewer('me', 'manager'), task({}))).toBe(true);
  });

  it('a caller has the calls assigned to them and assigns nothing', () => {
    const v = viewer('me', 'caller');
    const call = task({ ownerId: 'me', type: 'pension_office_call' });
    expect(maySee(v, call) && mayChange(v, call)).toBe(true);
    expect(mayAssign(v, call)).toBe(false);
    expect(maySee(v, { ...call, ownerId: null, createdBy: 'me' })).toBe(false);
    expect(maySee(v, task({ ownerId: 'me' }))).toBe(false);
  });

  it('the owner needs the right of the task type', () => {
    for (const [type, def] of Object.entries(STAFF_TASK_TYPES))
      expect(mayOwn('caller', type), type).toBe(can('caller', def.capability));
    expect(mayOwn('manager', 'unknown')).toBe(false);
  });
});
