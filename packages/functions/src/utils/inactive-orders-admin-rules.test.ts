/** Admin app: lib/inactive-order-rules.ts and the task's link. */
import { expect, it } from 'vitest';
import {
  decisionBody,
  decisionTitle,
  mayDecide,
  mayOpen,
  orderStatus,
  settingBody,
  type InactiveOrder,
} from '../../../../apps/admin/lib/inactive-order-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import { inactiveOrdersSettingSchema } from '../services/ops-settings';

const review = {
  version: 1,
  openedOn: '2029-02-15',
  openedNote: null,
  decision: null,
  reason: null,
  termsBasis: null,
  effectiveOn: null,
  decidedAt: null,
  decidedBy: null,
  blocksEnding: null,
  answeredSince: false,
  ended: false,
};
const order = (over: Partial<InactiveOrder> = {}): InactiveOrder => ({
  claimId: 'c1',
  name: 'Juan Specimen',
  orderedOn: '2027-02-15',
  state: 'open',
  owedSince: '2027-02-15',
  countedFrom: '2027-02-15',
  owed: ['Certificate'],
  reminders: [],
  stoppedDays: 0,
  standsStill: null,
  review,
  ...over,
});
const today = '2029-03-01';
const text = (o: InactiveOrder, startsOn: string | null = null) =>
  orderStatus(o, startsOn, today, (d) => d).text;

it('says where an order stands', () => {
  expect(text(order())).toBe('Waits for a decision');
  const due = order({ state: 'due', review: null });
  expect(text(due)).toContain('no start date');
  expect(text(due, '2029-04-01')).toBe('The review opens from 2029-04-01');
  expect(text(due, today)).toContain('next daily run');
  expect(
    text(order({ state: 'stopped', review: null, standsStill: 'On hold' }))
  ).toBe('No review now: On hold');
  const ended = { ...review, decision: 'end' as const, effectiveOn: today };
  const decided = (over = {}) =>
    text(order({ state: 'decided', review: { ...ended, ...over } }));
  expect(decided()).toBe('The order is to be ended from 2029-03-01');
  expect(decided({ answeredSince: true })).toContain('since');
  expect(decided({ ended: true })).toContain('the claim has ended');
});

it('offers opening without a review and deciding with one', () => {
  expect(mayOpen(order({ state: 'no_reminder' }))).toBe(true);
  expect(mayOpen(order({ state: 'stopped' }))).toBe(false);
  expect(mayDecide(order())).toBe(true);
  expect(mayDecide(order({ review: null }))).toBe(false);
  // Once decided it stays; the next period is opened, not decided.
  expect(mayDecide(order({ state: 'decided' }))).toBe(false);
  expect(mayDecide(order({ state: 'due' }))).toBe(false);
  expect(decisionTitle({ state: 'decided' })).toBe('Decision');
  expect(decisionTitle({ state: 'open' })).toContain('before');
  expect(mayDecide(order({ review: { ...review, ended: true } }))).toBe(false);
});

it('a decision to end needs the day and the clause', () => {
  const end = {
    decision: 'end' as const,
    reason: ' No answer ',
    effectiveOn: '2029-04-01',
    termsBasis: ' Clause 1 ',
  };
  const body = (over: object) => decisionBody({ ...end, ...over }, 3, today);
  expect(body({})).toEqual({
    decision: 'end',
    reason: 'No answer',
    effectiveOn: '2029-04-01',
    termsBasis: 'Clause 1',
    version: 3,
  });
  expect(body({ termsBasis: '' })).toBeNull();
  expect(body({ effectiveOn: '' })).toBeNull();
  expect(body({ effectiveOn: '2029-02-01' })).toBeNull();
  expect(body({ decision: 'continue', effectiveOn: '' })).toMatchObject({
    effectiveOn: null,
    termsBasis: null,
  });
});

it('the setting: the screen and the server allow the same months', () => {
  expect(inactiveOrdersSettingSchema.parse({})).toEqual({
    months: 24,
    startsOn: null,
  });
  expect(settingBody('24', '')).toEqual({ months: 24, startsOn: null });
  for (const n of ['5', '6', '120', '121', '7.5'])
    expect(!!settingBody(n, ''), n).toBe(
      inactiveOrdersSettingSchema.safeParse({ months: Number(n) }).success
    );
});

it('the task leads to its order', () => {
  expect(
    taskTarget(
      {
        type: 'inactive_order',
        source: { type: 'inactive_order', id: 'c1' },
        claim: null,
        createdByRule: 'inactive_order',
      } as never,
      true
    )?.path
  ).toBe('/inactive-orders?claim=c1');
});
