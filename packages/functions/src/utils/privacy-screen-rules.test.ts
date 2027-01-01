/** The page "Privacy requests"; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import * as screen from '../../../../apps/admin/lib/privacy-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import * as requests from './privacy-requests';
import * as retention from './retention-rules';

it('uses the lists of the server', () => {
  expect(screen.REQUEST_KINDS).toEqual(requests.REQUEST_KINDS);
  expect(screen.IDENTITY_STATUSES).toEqual(requests.IDENTITY_STATUSES);
  expect(screen.REQUEST_CHANNELS).toEqual(requests.REQUEST_CHANNELS);
  expect(screen.REQUEST_OUTCOMES).toEqual(requests.REQUEST_OUTCOMES);
  expect(Object.keys(screen.HOLD_KINDS)).toEqual([...retention.HOLD_KINDS]);
  expect(screen.CLOSURE_KINDS).toEqual(retention.CLOSURE_KINDS);
  expect(screen.CLOCK_BASES).toEqual(retention.CLOCK_BASES);
  expect(screen.REASONS).toEqual(retention.RECHECK_REASONS);
});

describe('a request', () => {
  it('shows its state', () => {
    const state = (over: object) =>
      screen.requestState({
        status: 'new',
        outcome: null,
        overdue: false,
        ...over,
      } as any);
    expect(state({})).toEqual({ tone: 'info', text: 'New' });
    expect(state({ overdue: true })).toEqual({
      tone: 'bad',
      text: 'New, answer overdue',
    });
    expect(state({ status: 'completed', outcome: 'refused' })).toEqual({
      tone: 'good',
      text: 'Refused',
    });
  });

  it('tells its history in words', () => {
    const text = (action: string, detail: string | null = null) =>
      screen.eventText({ action, detail });
    expect(text('created')).toBe('Request recorded');
    expect(text('status_changed', 'in_progress')).toBe('Status: In progress');
    expect(text('updated', 'actionTaken, responseText')).toBe(
      'Changed: what was done, answer'
    );
    expect(text('identity_checked', 'confirmed: By phone: VSNR')).toBe(
      'Identity check: Confirmed: By phone: VSNR'
    );
    expect(text('something_new', 'x')).toBe('something new: x');
  });

  it('saves only what changed', () => {
    const saved = { actionTaken: 'a', exceptions: 'b' } as any;
    const form = screen.workForm(saved);
    expect(screen.workPatch(form, saved)).toEqual({});
    expect(
      screen.workPatch({ ...form, exceptions: ' ', responseText: ' c ' }, saved)
    ).toEqual({ exceptions: null, responseText: 'c' });
  });
});

describe('a trial run', () => {
  const cls = (over: object = {}) => ({
    label: 'Uploads',
    eligible: 2,
    confirmed: true,
    changed: false,
    ...over,
  });
  const block = (classes: object[], status = 'prepared') =>
    screen.approvalBlock({ classes, status } as any);

  it('says why it cannot be approved', () => {
    expect(block([cls()])).toBeNull();
    expect(block([cls()], 'approved')).toMatch('already decided');
    expect(block([cls({ eligible: 0 })])).toMatch('nothing to approve');
    expect(block([cls({ confirmed: false })])).toMatch('not confirmed yet');
    expect(block([cls({ changed: true })])).toMatch('period changed');
    // A class with nothing in it does not stand in the way.
    expect(block([cls(), cls({ eligible: 0, confirmed: false })])).toBeNull();
  });

  it('asks separately for what was set aside before', () => {
    const again = cls({ setAsideBefore: 2, confirmed: false });
    const block = (classes: object[], confirmed?: boolean) =>
      screen.approvalBlock({ classes, status: 'prepared' } as any, confirmed);
    expect(block([again])).toMatch('set aside before');
    // Left out, it does not stand in the way; confirmed, it counts.
    expect(block([cls(), again])).toBeNull();
    expect(block([cls(), again], true)).toMatch('not confirmed yet');
  });

  it('says whether something was deleted', () => {
    expect(screen.batchState({ status: 'approved', deleted: 0 }).text).toBe(
      'Approved, nothing deleted'
    );
    expect(screen.batchState({ status: 'approved', deleted: 2 }).text).toBe(
      'Approved, 2 items deleted'
    );
    expect(
      screen.batchState({ status: 'approved', deleted: 2, deletedPartly: 1 })
        .text
    ).toBe('Approved, 2 items deleted, 1 partly');
  });

  it('names records and leads to them', () => {
    expect(
      screen.recordsText([{ table: 'claims.claim_documents', count: 3 }])
    ).toBe('3 × claim documents');
    expect(screen.periodText(1, 'months')).toBe('1 month');
    expect(screen.subjectHref({ type: 'claim', id: 'c' })).toBe('/claims/c');
    expect(screen.subjectHref({ type: 'user', id: 'u' })).toBeNull();
  });
});

it('a second application: given up, and taken back', () => {
  const g = (withdrawn: unknown) => ({ withdrawn });
  expect(
    screen.givenUpActions({ open: ['refiling_open'], givenUp: [] })
  ).toEqual({ record: true, withdraw: false });
  expect(screen.givenUpActions({ open: [], givenUp: [g(null)] })).toEqual({
    record: false,
    withdraw: true,
  });
  expect(
    screen.givenUpActions({ open: ['staff_task_open'], givenUp: [g({})] })
  ).toEqual({ record: false, withdraw: false });
});

it('Home opens the request and the run, also without a claim', () => {
  const target = (type: string) =>
    taskTarget(
      { type: 'x', source: { type, id: 'i1' }, claim: null } as any,
      true
    )?.path;
  expect(target('privacy_request')).toBe('/privacy-requests?request=i1');
  expect(target('retention_batch')).toBe('/privacy-requests?batch=i1');
});
