/** Texts and form of the hold on the claim page (apps/admin has no runner). */
import { describe, expect, it } from 'vitest';
import {
  answerBody,
  holdLines,
  holdStatus,
  stoppedInPortal,
} from '../../../../apps/admin/lib/correction-hold-rules';
import type {
  CorrectionHold,
  CorrectionHoldState,
} from '../../../../apps/admin/lib/correction-holds-api';

const hold = (x: Partial<CorrectionHold> = {}): CorrectionHold => ({
  id: 'h1',
  cause: 'correction',
  reason: 'Birth date',
  filingState: 'downloaded',
  downloadedVersion: 2,
  openedBy: { id: 'u', name: null, email: 'case@example.com' },
  openedAt: '2026-12-30',
  firmAnswer: null,
  copiesSetAside: false,
  postedVersion: null,
  firmAnswerNote: null,
  firmAnsweredBy: null,
  firmAnsweredAt: null,
  postedRecorded: null,
  endKind: null,
  endNote: null,
  endedBy: null,
  endedAt: null,
  ...x,
});
const state = (
  open: CorrectionHold | null,
  x: Partial<CorrectionHoldState> = {}
): CorrectionHoldState => ({
  claimId: 'c',
  open,
  history: [],
  posted: false,
  resumeBlock: null,
  allowed: {
    open: false,
    answer: false,
    changeAnswer: false,
    resume: false,
    settle: false,
  },
  ...x,
});

describe('holdStatus', () => {
  it('says who has to act', () => {
    expect(holdStatus(state(null))).toBeNull();
    expect(holdStatus(state(hold()))?.next).toMatch(/version 2/);
    // "Not posted" alone is not enough: the copies are still there.
    expect(holdStatus(state(hold({ firmAnswer: 'not_posted' })))?.text).toMatch(
      /has to answer/
    );
    const clear = hold({ firmAnswer: 'not_posted', copiesSetAside: true });
    expect(holdStatus(state(clear, { resumeBlock: 'Check it' }))?.next).toBe(
      'Check it'
    );
    expect(holdStatus(state(clear))?.next).toMatch(/Resume/);
    expect(holdStatus(state(hold({ firmAnswer: 'posted' })))?.next).toMatch(
      /^No new pack/
    );
    expect(holdStatus(state(hold(), { posted: true }))?.text).toMatch(
      /already posted/
    );
  });

  it('a posting date without a pack: says where to record "not posted"', () => {
    const early = hold({ filingState: 'released', downloadedVersion: null });
    const allowed = { ...state(null).allowed, answer: true };
    const x = { resumeBlock: 'A posting date is recorded.', allowed };
    expect(holdStatus(state(early, x))?.next).toBe(
      'A posting date is recorded. If nothing was posted, record that under “Record the law firm’s answer”.'
    );
    expect(holdStatus(state(early, { resumeBlock: 'Check it' }))?.next).toBe(
      'Check it'
    );
    const said = { firmAnswer: 'not_posted', firmAnsweredAt: 'x' } as const;
    expect(holdLines({ ...early, ...said }, (d) => d).join()).toMatch(
      /not posted, it never had a pack/
    );
  });
});

it('holdLines tells the history in order', () => {
  expect(
    holdLines(
      hold({
        firmAnswer: 'not_posted',
        copiesSetAside: true,
        firmAnsweredAt: '2026-12-31',
        firmAnswerNote: 'By phone',
        endKind: 'resumed',
        endedAt: '2027-01-02',
      }),
      (d) => d
    )
  ).toEqual([
    'Held 2026-12-30 by case@example.com',
    'Law firm: not posted, copies set aside (2026-12-31, former staff member). By phone',
    'Resumed 2027-01-02 by former staff member',
  ]);
});

it('answerBody waits for an answer, a note and a version', () => {
  const form = {
    holdId: 'h1',
    answer: 'posted' as const,
    copiesSetAside: true,
    postedVersion: '2',
    note: ' By phone ',
  };
  expect(answerBody({ ...form, answer: '' })).toBeNull();
  expect(answerBody({ ...form, note: ' ' })).toBeNull();
  expect(answerBody({ ...form, postedVersion: '' })).toBeNull();
  expect(answerBody(form)).toEqual({
    holdId: 'h1',
    answer: 'posted',
    postedVersion: 2,
    note: 'By phone',
  });
  expect(answerBody({ ...form, answer: 'not_posted' })).toEqual({
    holdId: 'h1',
    answer: 'not_posted',
    copiesSetAside: true,
    note: 'By phone',
  });
});

it('names who had recorded "posted" after it was taken back', () => {
  const posted = {
    postedRecorded: {
      by: { id: 'u', name: null, email: 'case@example.com' },
      at: '2026-12-30',
    },
    firmAnsweredAt: '2026-12-31',
  };
  const line = '“Posted” was recorded 2026-12-30 by case@example.com';
  const same = (iso: string) => iso;
  expect(
    holdLines(hold({ ...posted, firmAnswer: 'not_posted' }), same)
  ).toContain(line);
  expect(
    holdLines(hold({ ...posted, firmAnswer: 'posted' }), same)
  ).not.toContain(line);
});

it('says of a stopped case whether the firm has a pack', () => {
  expect(stoppedInPortal(true)).toMatch(/has the pack and may have posted/);
  expect(stoppedInPortal(false)).toMatch(/never downloaded a pack/);
  expect(stoppedInPortal(false)).not.toMatch(/may have posted/);
});
