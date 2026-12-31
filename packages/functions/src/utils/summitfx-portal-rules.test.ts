import { describe, expect, it } from 'vitest';
import {
  bookingBlocked,
  correctionBlocked,
  dispatchBlocked,
  invitationNotice,
  nextStep,
  parseAmount,
  paymentTarget,
  portalClosed,
  queueItems,
  rateText,
  signInProblem,
  staffView,
  waitingItems,
} from '../../../../apps/admin/lib/summitfx-portal-rules';
import type { PortalItem } from '../../../../apps/admin/lib/summitfx-portal-api';
import {
  isPaymentOperator,
  operatorMayUse,
} from '../middleware/payment-operator';
import {
  bookingHolds,
  earliestDispatch,
  openSteps,
  queuesOf,
} from '../services/summitfx-portal/state';

const today = '2027-01-08';
const item = (over: Partial<PortalItem> = {}) =>
  ({
    releaseId: 'r',
    queues: ['dispatch'],
    steps: ['dispatch'],
    amountEur: 10_000,
    setUpOn: '2027-01-04',
    bookedOn: '2027-01-06',
    earliestDispatch: '2027-01-06',
    question: null,
    funding: {
      receivedEur: 10_000,
      remainingEur: 0,
      completedOn: '2027-01-05',
      transfers: [{ lineId: 'a' }, { lineId: 'b' }],
    },
    ...over,
  }) as PortalItem;
const question = { message: 'Which branch?', askedOn: today };

describe('payment portal lists', () => {
  it('a payout with a question stays, at the end of its list', () => {
    const items = [
      item({ releaseId: '1', question }),
      item({ releaseId: '2' }),
      item({ releaseId: '3', queues: [] }),
    ];
    expect(queueItems(items, 'dispatch').map((i) => i.releaseId)).toEqual([
      '2',
      '1',
    ]);
    expect(waitingItems(items).map((i) => i.releaseId)).toEqual(['3']);
    expect(nextStep(items[0])).toMatch(/customer service/);
  });

  it('setup and funding in either order', () => {
    const none = null as never;
    const set = { id: 's' } as never;
    const part = { sent: 5_000, completedOn: null } as never;
    const full = { sent: 10_000, completedOn: today } as never;
    const s = (setup: never, transfer: never, booking: never) => ({
      setup,
      transfer,
      booking,
    });
    expect(queuesOf(s(none, none, none))).toEqual(['setup']);
    expect(queuesOf(s(none, part, none))).toEqual(['setup', 'booking']);
    expect(queuesOf(s(set, none, none))).toEqual([]);
    expect(queuesOf(s(set, full, none))).toEqual(['booking']);
    expect(queuesOf(s(set, full, set))).toEqual(['dispatch']);
    expect(openSteps(s(none, part, none))).toEqual([
      'setup',
      'funding',
      'booking',
      'dispatch',
    ]);
  });
});

describe('booking and dispatch forms', () => {
  it('reads amounts and refuses a decimal comma', () => {
    expect(parseAmount('905,000.50')).toBe(905_000.5);
    expect(parseAmount('9,05,000.50')).toBe(905_000.5);
    expect(parseAmount(' 905 000 ')).toBe(905_000);
    for (const bad of ['905,50', '1.234', '0', '-5', '', '1,00', '1e5'])
      expect(parseAmount(bad), bad).toBeNull();
    expect(rateText(905_000.5, 10_000, 'INR')).toBe('EUR 1 = INR 90.500050');
    expect(rateText(null, 10_000, 'INR')).toBeNull();
  });

  it('asks for every transfer before the booking', () => {
    const form = { bookedOn: today, received: ['a', 'b'] };
    expect(bookingBlocked(item(), form, today)).toBeNull();
    expect(bookingBlocked(item(), { ...form, received: ['a'] }, today)).toMatch(
      /every/
    );
    expect(
      bookingBlocked(item(), { ...form, bookedOn: '2027-01-04' }, today)
    ).toMatch(/before/);
    expect(bookingBlocked(item({ setUpOn: null }), form, today)).toMatch(
      /set up/
    );
    expect(bookingBlocked(item({ question }), form, today)).toMatch(/answer/);
  });

  it('dispatch from the booking day through today', () => {
    const form = {
      amount: '905,000',
      sentOn: today,
      expectedArrival: '',
      recipientChecked: true,
      fullAmountChecked: true,
    };
    const blocked = (over: object) =>
      dispatchBlocked(item(), { ...form, ...over }, today);
    expect(blocked({})).toBeNull();
    expect(blocked({ sentOn: '2027-01-05' })).toMatch(/before 2027-01-06/);
    expect(blocked({ sentOn: '2027-01-09' })).toMatch(/future/);
    expect(blocked({ expectedArrival: '2027-01-07' })).toMatch(/arrival/);
    expect(blocked({ recipientChecked: false })).toMatch(/Confirm/);
    expect(
      earliestDispatch({
        booking: { bookedOn: '2027-01-06' },
        retryFrom: '2027-01-07',
      } as never)
    ).toBe('2027-01-07');
  });

  it('a changed funding transfer no longer backs the booking', () => {
    const paidAt = new Date('2027-01-05T09:00:00Z');
    const paid = { amount: '10000.00', paidOn: '2027-01-05', paidAt };
    const holds = (over: object) =>
      bookingHolds([{ payoutLineId: 'a', ...paid }], [
        { id: 'a', kind: 'client', status: 'paid', ...paid, ...over },
      ] as never);
    expect(holds({})).toBe(true);
    for (const over of [
      { status: 'open' },
      { amount: '9999.99' },
      { paidOn: '2027-01-06' },
      { paidAt: new Date('2027-01-06T09:00:00Z') },
      { id: 'b' },
    ])
      expect(holds(over)).toBe(false);
    expect(bookingHolds([], [])).toBe(false);
  });
});

describe('the operator account', () => {
  it('opens the portal and the sign-in, no other route', () => {
    const may = (path: string) => operatorMayUse('payment_operator', path);
    expect(may('/api/summitfx/payouts')).toBe(true);
    expect(may('/api/auth/me')).toBe(true);
    for (const path of [
      '/api/claims',
      '/api/admin/summitfx/operators',
      '/api/summitfxx',
      '/api/files/x',
    ])
      expect(may(path), path).toBe(false);
    expect(operatorMayUse('user', '/api/claims')).toBe(true);
    expect(isPaymentOperator('admin')).toBe(false);
  });

  it('follows only links into the portal', () => {
    expect(paymentTarget('/summitfx?payout=1')).toBe('/summitfx?payout=1');
    for (const bad of ['//evil.test/summitfx', '/portal', '/summitfxx', null])
      expect(paymentTarget(bad)).toBeNull();
    expect(signInProblem('challenge_invalid', 401)).toMatch(/new link/);
    expect(signInProblem(undefined, 401, 3)).toMatch(/left: 3/);
  });
});

describe('claim page', () => {
  const release = {
    releaseId: 'r',
    setUpOn: null,
    bookedOn: null,
    sentOn: null,
    outstanding: 'recipient not set up',
    question: null,
    answered: [],
  };
  const view = (enabled: boolean, over: object = {}) =>
    staffView({ enabled, releases: [{ ...release, ...over }] }, 'r');

  it('hides the staff form only while the portal is on and nothing is sent', () => {
    expect(staffView(undefined, 'r')).toBeNull();
    expect(staffView({ enabled: true, releases: [] }, 'r')).toBeNull();
    expect(view(false)).toBeNull();
    expect(view(true)).toMatchObject({ hideForm: true });
    expect(view(true, { sentOn: today })).toMatchObject({ hideForm: false });
    expect(view(false, { setUpOn: today })).toMatchObject({ hideForm: false });
  });

  it('what SummitFX confirmed: a manager only, and with a reason', () => {
    const confirmed = {
      amount: 1,
      currency: 'INR',
      sentOn: today,
      expectedArrival: null,
    };
    // Shown even when nothing of this instruction was set up in the portal.
    expect(view(false, { sentOn: today, confirmed })).toMatchObject({
      hideForm: false,
    });
    expect(correctionBlocked(false, false, '')).toBeNull();
    expect(correctionBlocked(true, false, 'Typo')).toMatch(/Only a manager/);
    expect(correctionBlocked(true, true, '  ')).toMatch(/reason/);
    expect(correctionBlocked(true, true, 'Typo')).toBeNull();
  });

  it('a failed invitation mail does not look like a sent one', () => {
    expect(invitationNotice('a@example.com', true).ok).toBe(true);
    expect(invitationNotice('a@example.com', false)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/could not be sent.*again/),
    });
  });

  it('switched off is an address that does not exist', () => {
    expect(portalClosed(404)).toBe(true);
    for (const other of [401, 403, 500, undefined])
      expect(portalClosed(other)).toBe(false);
  });
});
