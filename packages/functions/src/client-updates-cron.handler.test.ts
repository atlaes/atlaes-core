import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const order: string[] = [];
  const step = (name: string, value: unknown) => async () => {
    order.push(name);
    return value;
  };
  const tasks = { closed: 1, released: 0, opened: 2 };
  return { order, step, tasks, runDaily: vi.fn() };
});
vi.mock('./services/law-firm', () => ({
  LawFirmService: { warnOverdueSubmissions: h.step('overdue', 0) },
}));
vi.mock('./services/claim-review', () => ({
  ClaimReviewService: { runDaily: h.step('review', null) },
}));
vi.mock('./services/client-updates', () => ({
  ClientUpdatesService: { runDaily: () => h.runDaily() },
}));
vi.mock('./services/staff-tasks/sources', () => ({
  StaffTaskSources: {
    daily: h.step('tasks', h.tasks),
    closeStale: h.step('tasks', 1),
  },
}));

import { handler } from './client-updates-cron.handler';

describe('client updates cron', () => {
  beforeEach(() => {
    h.order.length = 0;
  });

  it('checks the staff tasks after the client updates', async () => {
    h.runDaily.mockImplementation(h.step('updates', { warnings: [] }));
    const res = await handler({});
    expect(h.order).toEqual(['overdue', 'review', 'updates', 'tasks']);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).staffTasks).toEqual(h.tasks);
  });

  it('checks them also when the client updates fail', async () => {
    h.runDaily.mockRejectedValue(new Error('down'));
    const res = await handler({});
    expect(res.statusCode).toBe(500);
    expect(h.order.at(-1)).toBe('tasks');
    expect(JSON.parse(res.body).staffTasks).toEqual(h.tasks);
  });
});
