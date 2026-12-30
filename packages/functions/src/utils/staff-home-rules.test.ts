/** Home's rules; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  assignSummary,
  cardsAreStale,
  commonAssignees,
  contextQuery,
  countdown,
  filterQueue,
  greeting,
  holdsText,
  homeHref,
  keepTask,
  nextTask,
  parseContext,
  reasonNeeded,
  taskHref,
  visibleQueue,
  type QueueContext,
} from '../../../../apps/admin/lib/staff-home-rules';

const mine: QueueContext = { tab: 'my_work' };
const claim = { id: 'c1', reference: 'GPR-1' };
const task = (id: string, over: object = {}) =>
  ({
    id,
    type: 'general',
    group: 'today',
    filters: [],
    source: null,
    createdByRule: null,
    claim,
    owner: null,
    ...over,
  }) as any;
const ids = (tasks: { id: string }[]) => tasks.map((t) => t.id);

it('greets with the wording of the handover', () => {
  expect(greeting(9, 'Trixie', 18)).toBe(
    'Good morning, Trixie. You have 18 tasks requiring attention today.'
  );
  expect(greeting(12, 'Mei', 1)).toBe(
    'Good afternoon, Mei. You have 1 task requiring attention today.'
  );
  expect(greeting(18, ' ', 0)).toBe(
    'Good evening. You have 0 tasks requiring attention today.'
  );
  expect(greeting(18, 'Mei', null)).toBe('Good evening, Mei.');
});

describe('the list in the address', () => {
  it('survives the way to a claim and back', () => {
    const all: QueueContext[] = [
      mine,
      { tab: 'my_work', scope: 'unassigned', filter: 'documents' },
      { tab: 'my_work', filter: 'new', upcoming: true },
      { tab: 'team', owner: 'u1', group: 'overdue' },
      { tab: 'management' },
    ];
    for (const ctx of all)
      expect(parseContext(new URLSearchParams(contextQuery(ctx)))).toEqual(ctx);
  });

  it('opens on the remembered tab only when it names none', () => {
    const tab = (q: string) =>
      parseContext(new URLSearchParams(q), 'management').tab;
    expect(tab('')).toBe('management');
    expect(tab('tab=nonsense')).toBe('management');
    expect(tab('tab=my_work')).toBe('my_work');
  });

  it('returns to the row', () => {
    expect(homeHref({ tab: 'my_work', filter: 'payments' }, 't1')).toBe(
      '/home?tab=my_work&filter=payments#task-t1'
    );
  });
});

describe('what is shown', () => {
  const tasks = [
    task('a', { group: 'urgent', filters: ['payments'] }),
    task('b', { group: 'today', filters: ['documents'] }),
    task('c', { group: 'upcoming' }),
    task('d', { group: 'upcoming', type: 'drv_letter' }),
  ];

  it('filters by kind and by the selected count', () => {
    expect(ids(filterQueue(tasks, { ...mine, filter: 'documents' }))).toEqual([
      'b',
    ]);
    const team = (group?: QueueContext['group']) =>
      ids(visibleQueue(tasks, { tab: 'team', owner: 'u', group }));
    expect(team()).toEqual(['a', 'b', 'c', 'd']);
    expect(team('current')).toEqual(['a', 'b']);
    expect(team('upcoming')).toEqual(['c', 'd']);
  });

  it('keeps reviews in sight while Upcoming is folded', () => {
    expect(ids(visibleQueue(tasks, mine))).toEqual(['a', 'b', 'd']);
    expect(visibleQueue(tasks, { ...mine, upcoming: true })).toHaveLength(4);
  });
});

describe('links', () => {
  const open = (over: object, caseStaff = true) =>
    taskHref(task('t1', over), { ...mine, filter: 'payments' }, caseStaff);
  const back = 'task=t1&from=tab%3Dmy_work%26filter%3Dpayments';

  it('lead to the section of the work', () => {
    const source = (type: string) => ({ source: { type, id: 's1' } });
    expect(open(source('claim_review'))).toBe(`/claims/c1?${back}#review`);
    expect(open(source('payout_task'))).toBe(`/claims/c1?${back}#payout`);
    expect(open(source('drv_letter'))).toBe(`/letters?letter=s1&${back}`);
    expect(open({ ...source('lead'), claim: null })).toBe(
      `/eligibility-leads?lead=s1&${back}`
    );
    expect(open({ type: 'customer_update' })).toBe(
      `/claims/c1?${back}#client-emails`
    );
    expect(
      open({ ...source('internal_review'), type: 'internal_review' })
    ).toBe(`/claims/c1?${back}#internal-reviews`);
    // "Read the answer", for the person who asked.
    expect(open({ createdByRule: 'internal_review_answered' })).toBe(
      `/claims/c1?${back}#internal-reviews`
    );
    expect(open({})).toBe(`/claims/c1?${back}#tasks`);
    expect(open({ claim: null })).toBeNull();
  });

  it('never send the caller to a claim', () => {
    expect(open({ type: 'pension_office_call' }, false)).toBe(
      `/follow-ups?${back}`
    );
  });
});

it('keeps the task when a page rewrites its own address', () => {
  // What Follow-ups does as soon as it opens (the caller's only page).
  const href = taskHref(task('t1'), { ...mine, filter: 'new' }, false)!;
  const query = keepTask(new URLSearchParams(href.split('?')[1]), {
    list: 'office',
    range: 'due',
  });
  const after = new URLSearchParams(query);
  expect(after.get('list')).toBe('office');
  expect(after.get('task')).toBe('t1');
  expect(parseContext(new URLSearchParams(after.get('from')!))).toEqual({
    ...mine,
    filter: 'new',
  });
  expect(keepTask(new URLSearchParams(), { list: 'office' })).toBe(
    'list=office'
  );
});

describe('opening the next task by itself', () => {
  it('counts down after the task is done', () => {
    expect(countdown('done', null, false)).toBe(5);
    expect(countdown('tick', 5, false)).toBe(4);
    expect(countdown('tick', 1, false)).toBe(0);
    expect(countdown('tick', null, false)).toBeNull();
  });
  it('never does it over unsaved text or a field in use', () => {
    expect(countdown('done', null, true)).toBeNull();
    expect(countdown('tick', 3, true)).toBeNull();
    expect(countdown('field_used', 3, false)).toBeNull();
    expect(countdown('stay', 3, false)).toBeNull();
  });
  it('counts text that is still on the page', () => {
    expect(holdsText([])).toBe(false);
    expect(holdsText([{ isConnected: true, text: '  ' }])).toBe(false);
    // Sent, and its form is gone.
    expect(holdsText([{ isConnected: false, text: 'Dear Mei' }])).toBe(false);
    expect(
      holdsText([
        { isConnected: true, text: '' },
        { isConnected: true, text: 'half a note' },
      ])
    ).toBe(true);
  });
});

describe('the next task', () => {
  const order = ['a', 'b', 'c', 'd'];
  it('follows the one just done, skipping what others finished', () => {
    expect(nextTask(order, 'b', [task('a'), task('d')])?.id).toBe('d');
    // Not closed yet: skipped, not repeated.
    expect(
      nextTask(
        order,
        'b',
        order.map((i) => task(i))
      )?.id
    ).toBe('c');
  });
  it('goes on with what is left after the last one, then stops', () => {
    expect(nextTask(order, 'd', [task('a'), task('new')])?.id).toBe('a');
    expect(nextTask([], 'x', [task('a')])?.id).toBe('a');
    expect(nextTask(order, 'd', [task('d')])).toBeNull();
  });
});

describe('assigning', () => {
  const p = (id: string) => ({ id, name: id, email: `${id}@example.com` });
  it('offers only people who may own every selected task', () => {
    expect(
      ids(
        commonAssignees([
          [p('a'), p('b'), p('c')],
          [p('b'), p('c')],
        ])
      )
    ).toEqual(['b', 'c']);
    expect(commonAssignees([])).toEqual([]);
  });
  it('asks for a reason when a task is taken from someone', () => {
    expect(reasonNeeded([task('t')], 'a')).toBe(false);
    expect(reasonNeeded([task('t', { owner: p('a') })], 'a')).toBe(false);
    expect(reasonNeeded([task('t', { owner: p('b') })], 'a')).toBe(true);
  });
  it('names each task that was not changed', () => {
    expect(
      assignSummary(
        {
          assigned: 1,
          refused: 1,
          results: [
            { id: 'a', result: 'assigned' },
            { id: 'b', result: 'unchanged' },
            { id: 'c', result: 'refused', error: 'Already closed' },
          ],
        },
        (id) => `Task ${id}`
      )
    ).toEqual({
      text: '1 task assigned. 1 already belonged to this person. 1 not changed:',
      problems: ['Task c: Already closed'],
    });
  });
});

describe('when the cards on the page load again', () => {
  const at = (id: string, open: boolean | null) => ({ id, open });

  it('after the task was closed, and with the next one on the page', () => {
    expect(cardsAreStale(at('a', true), at('a', false))).toBe(true);
    expect(cardsAreStale(at('a', true), at('b', null))).toBe(true);
    expect(cardsAreStale(at('a', false), at('b', true))).toBe(true);
  });

  it('not when the bar appears, loads or stays as it was', () => {
    expect(cardsAreStale(null, at('a', null))).toBe(false);
    expect(cardsAreStale(at('a', null), at('a', true))).toBe(false);
    expect(cardsAreStale(at('a', null), at('a', false))).toBe(false);
    expect(cardsAreStale(at('a', true), at('a', true))).toBe(false);
  });
});

it('opens the place where letters, documents and outside payments are worked', () => {
  const href = (over: object) => taskHref(task('t1', over), mine, true);
  expect(
    href({ type: 'drv_letter', source: { type: 'drv_letter', id: 'l1' } })
  ).toContain('/letters?letter=l1');
  expect(
    href({
      type: 'returned_document',
      source: { type: 'client_task', id: 'x' },
    })
  ).toMatch(/^\/claims\/c1\?.*#client-files$/);
  expect(
    href({
      type: 'outside_payment',
      claim: null,
      source: { type: 'outside_handoff', id: 'x' },
    })
  ).toMatch(/^\/payments\?.*#outside$/);
});
