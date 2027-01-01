import { describe, expect, it } from 'vitest';
import {
  ageDays,
  compareQueue,
  countQueue,
  filtersOf,
  interventionDays,
  interventionReasons,
  isNewTo,
  queueFilters,
  queueGroup,
  type QueueFacts,
} from './staff-queue';

const today = '2027-01-13';
const task = (id: string, over: Partial<QueueFacts> = {}): QueueFacts => ({
  id,
  priority: 'normal',
  dueDate: '2027-01-20',
  hardDeadline: null,
  receivedAt: '2027-01-10T09:00:00Z',
  ...over,
});

describe('groups', () => {
  it('puts each task in one group, urgent before its date', () => {
    const group = (over: Partial<QueueFacts>) =>
      queueGroup(task('t', over), today);
    expect(group({ dueDate: '2027-01-12' })).toBe('overdue');
    expect(group({ dueDate: today })).toBe('today');
    expect(group({ dueDate: '2027-01-14' })).toBe('upcoming');
    expect(group({ dueDate: '2027-01-12', priority: 'urgent' })).toBe('urgent');
  });

  it('does not hide a formal deadline behind a later due date', () => {
    expect(queueGroup(task('t', { hardDeadline: today }), today)).toBe('today');
    expect(queueGroup(task('t', { hardDeadline: '2027-02-01' }), today)).toBe(
      'upcoming'
    );
  });

  it('sorts by group, nearest deadline, then the oldest task', () => {
    const sorted = [
      task('later', { dueDate: '2027-01-21' }),
      task('young', { receivedAt: '2027-01-12T09:00:00Z' }),
      task('old', { receivedAt: '2027-01-02T09:00:00Z' }),
      task('today', { dueDate: today }),
      task('overdue', { dueDate: '2027-01-11' }),
      task('urgent', { priority: 'urgent', dueDate: '2027-02-01' }),
    ].sort(compareQueue(today));
    expect(sorted.map((t) => t.id)).toEqual([
      'urgent',
      'overdue',
      'today',
      'old',
      'young',
      'later',
    ]);
  });

  it('counts current as the first three groups, each task once', () => {
    expect(
      countQueue(
        [
          task('a', { priority: 'urgent', dueDate: '2027-01-01' }),
          task('b', { dueDate: '2027-01-12' }),
          task('c', { dueDate: today }),
          task('d', { dueDate: today }),
          task('e'),
        ],
        today
      )
    ).toEqual({ urgent: 1, overdue: 1, today: 2, current: 4, upcoming: 1 });
  });

  it('counts the age in Berlin calendar days', () => {
    // 23:30 UTC is already the next day in Berlin.
    expect(ageDays('2027-01-12T23:30:00Z', today)).toBe(0);
    expect(ageDays('2027-01-12T22:30:00Z', today)).toBe(1);
    expect(ageDays('2027-01-14T10:00:00Z', today)).toBe(0);
  });
});

describe('filters', () => {
  const facts = { isNew: false, covered: false, rejection: false };
  const keys = (...args: Parameters<typeof queueFilters>) =>
    queueFilters(...args).map((f) => f.key);

  it('maps the task types', () => {
    const of = (type: string) => filtersOf({ ...facts, type });
    expect(of('customer_update')).toEqual(['customer_updates']);
    expect(of('correction_review')).toEqual(['documents']);
    expect(of('application_review')).toEqual(['applications']);
    expect(of('eligibility_review')).toEqual(['applications']);
    expect(of('drv_letter')).toEqual(['drv_letters']);
    expect(of('payout_alert')).toEqual(['payments']);
    expect(of('possible_duplicate')).toEqual(['payments']);
    expect(of('email_backlog')).toEqual(['payments']);
    expect(of('internal_review')).toEqual(['internal_reviews']);
    expect(of('general')).toEqual([]);
    expect(
      filtersOf({
        type: 'drv_letter',
        isNew: true,
        covered: true,
        rejection: true,
      })
    ).toEqual(['drv_letters', 'new', 'rejections', 'cover']);
  });

  it('offers by role, and only what has a task type', () => {
    const base = [
      'all',
      'customer_updates',
      'documents',
      'applications',
      'drv_letters',
      'payments',
      'new',
    ];
    const types = [
      'customer_update',
      'correction_review',
      'application_review',
      'drv_letter',
      'payout_alert',
    ];
    expect(keys('case_manager', types)).toEqual(base);
    expect(keys('manager', types)).toEqual([...base, 'rejections', 'cover']);
    expect(keys('caller')).toEqual(['all', 'new']);
    expect(keys('case_manager', ['drv_letter'])).toEqual([
      'all',
      'drv_letters',
      'new',
    ]);
  });
});

describe('new since the last visit', () => {
  const since = new Date('2027-01-12T16:00:00Z');
  const event = (action: string, over: object = {}) => ({
    action,
    actorId: 'someone' as string | null,
    toValue: null as string | null,
    createdAt: new Date('2027-01-13T08:00:00Z'),
    ...over,
  });
  const isNew = (e: ReturnType<typeof event>, owner: string | null = 'me') =>
    isNewTo('me', owner, [e], since);

  it('is what others created, reopened or gave to me after it', () => {
    expect(isNew(event('created'))).toBe(true);
    expect(isNew(event('created', { actorId: null }))).toBe(true);
    expect(isNew(event('reopened'))).toBe(true);
    expect(isNew(event('reassigned', { toValue: 'me' }))).toBe(true);
    expect(isNew(event('unassigned'), null)).toBe(true);
    // Given to the person I cover for.
    expect(isNew(event('assigned', { toValue: 'away' }), 'away')).toBe(true);
  });

  it('is not my own doing, a change of facts, or older', () => {
    expect(isNew(event('created', { actorId: 'me' }))).toBe(false);
    expect(isNew(event('assigned', { actorId: 'me', toValue: 'me' }))).toBe(
      false
    );
    expect(isNew(event('reassigned', { toValue: 'other' }))).toBe(false);
    expect(isNew(event('due_date_changed'))).toBe(false);
    expect(isNew(event('created', { createdAt: since }))).toBe(false);
    expect(isNewTo('me', 'me', [event('created')], null)).toBe(false);
  });
});

it('managers step in for urgent, endangered, escalated and nobody’s work', () => {
  const days = interventionDays(today, new Set(), 1);
  expect(days).toEqual({
    nextWorkingDay: '2027-01-14',
    lastAlertedDueDate: '2027-01-11',
  });
  const reasons = (over: object) =>
    interventionReasons(
      {
        priority: 'normal',
        dueDate: '2027-01-11',
        hardDeadline: null,
        ownerId: 'x',
        workerId: 'x',
        overdueAlertedAt: null,
        ...over,
      },
      days
    );
  // Overdue alone is the owner's.
  expect(reasons({})).toEqual([]);
  expect(reasons({ overdueAlertedAt: new Date() })).toEqual(['escalated']);
  // Alerted before, but moved to a later date; not overdue as long again.
  for (const dueDate of ['2027-01-15', '2027-01-12'])
    expect(reasons({ overdueAlertedAt: new Date(), dueDate })).toEqual([]);
  expect(
    reasons({ priority: 'urgent', ownerId: null, workerId: null })
  ).toEqual(['urgent', 'unassigned']);
  // The owner is away: covered, or not.
  expect(reasons({ workerId: 'substitute' })).toEqual([]);
  expect(reasons({ workerId: null })).toEqual(['uncovered']);
  // A formal deadline counts whatever the internal date says.
  for (const hardDeadline of ['2027-01-12', today, '2027-01-14'])
    expect(reasons({ hardDeadline, dueDate: '2027-01-18' })).toEqual([
      'deadline',
    ]);
  expect(reasons({ hardDeadline: '2027-01-15' })).toEqual([]);
});

it('counts a formal deadline to the next Berlin working day', () => {
  const next = (day: string, closed: string[] = []) =>
    interventionDays(day, new Set(closed), 1).nextWorkingDay;
  // A Friday; a closure on the Monday after it.
  expect(next('2027-01-15')).toBe('2027-01-18');
  expect(next('2027-01-15', ['2027-01-18'])).toBe('2027-01-19');
  // New Year and the weekend after it.
  expect(next('2026-12-31')).toBe('2027-01-04');
});
