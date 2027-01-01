import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const order: string[] = [];
  const step = (name: string, value: unknown) => async () => {
    order.push(name);
    return value;
  };
  const tasks = {
    closed: 1,
    released: 0,
    opened: 2,
    alerted: 0 as number | null,
  };
  return { order, step, tasks, runDaily: vi.fn() };
});
vi.mock('./services/law-firm', () => ({
  LawFirmService: { warnOverdueSubmissions: h.step('overdue', 0) },
}));
vi.mock('./services/claim-review', () => ({
  ClaimReviewService: { runDaily: h.step('review', null) },
}));
vi.mock('./services/identity-window', () => ({
  sendIdentityInvitations: h.step('invitations', { sent: 0, failed: 0 }),
}));
vi.mock('./services/client-updates', () => ({
  ClientUpdatesService: { runDaily: () => h.runDaily() },
}));
vi.mock('./services/refund-milestones', () => ({
  runMilestonesDaily: h.step('milestones', {}),
}));
vi.mock('./services/staff-tasks/sources', () => ({
  StaffTaskSources: {
    daily: h.step('tasks', h.tasks),
    closeStale: h.step('tasks', 1),
  },
}));

import { desc, eq } from 'drizzle-orm';
import { db } from './utils/db';
import { scheduledRuns } from './drizzle/schema/scheduled-runs';
import { handler } from './client-updates-cron.handler';

const lastRun = async () =>
  (
    await db
      .select()
      .from(scheduledRuns)
      .where(eq(scheduledRuns.job, 'client_updates'))
      .orderBy(desc(scheduledRuns.startedAt))
      .limit(1)
  )[0];

describe('client updates cron', () => {
  beforeEach(() => {
    h.order.length = 0;
  });

  it('checks the staff tasks after the client updates', async () => {
    h.runDaily.mockImplementation(h.step('updates', { warnings: [] }));
    const res = await handler({});
    expect(h.order).toEqual([
      'overdue',
      'review',
      'invitations',
      'updates',
      'tasks',
      'milestones',
    ]);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).staffTasks).toEqual(h.tasks);
    expect(await lastRun()).toMatchObject({
      status: 'ok',
      error: null,
      result: { warnings: 0, staffTasks: h.tasks },
    });
  });

  it('a part that failed marks the recorded run as failed', async () => {
    h.runDaily.mockImplementation(h.step('updates', { warnings: [] }));
    h.tasks.alerted = null;
    const res = await handler({});
    h.tasks.alerted = 0;
    expect(res.statusCode).toBe(200);
    expect(await lastRun()).toMatchObject({
      status: 'failed',
      error: 'Alerts for overdue staff tasks: see the log',
    });
  });

  it('checks them also when the client updates fail', async () => {
    h.runDaily.mockRejectedValue(new Error('down'));
    const res = await handler({});
    expect(res.statusCode).toBe(500);
    expect(h.order.slice(-2)).toEqual(['tasks', 'milestones']);
    expect(JSON.parse(res.body).staffTasks).toEqual(h.tasks);
  });
});
