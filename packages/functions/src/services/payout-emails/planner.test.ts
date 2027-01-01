/**
 * Acceptance checks of the escrow payout spec (30 Oct 2026, "Build checks
 * and launch settings") against the pure planner.
 */
import { describe, expect, it } from 'vitest';
import {
  addWorkingDays,
  planPayoutActions,
  type PlannedAction,
  type PlannerCase,
  type PlannerRelease,
} from './planner';
import { DEFAULT_PAYOUT_TIMERS } from '../ops-settings';
import { NO_CLOSURES } from '../working-days';

const decision = {
  id: 'd1',
  atlaesReceivedAt: '2026-11-02',
  reviewBy: '2026-11-25',
  reviewOutcome: null,
  formal: null,
} as const;

function release(over: Partial<PlannerRelease> = {}): PlannerRelease {
  return {
    id: 'r1',
    status: 'open',
    fundsRecordedOn: '2026-11-03',
    invitedOn: null,
    signable: true,
    matched: true,
    route: 'A',
    queued: false,
    clientLinePaidOn: null,
    onward: { transferDate: null, hasReceipt: false, expectedArrival: null },
    expectedArrival: null,
    receiptStatus: null,
    ...over,
  };
}

function kase(over: Partial<PlannerCase> = {}): PlannerCase {
  return {
    claimId: 'c1',
    product: 'gpr',
    today: '2026-11-03',
    decision: { ...decision },
    pendingUpload: false,
    releases: [],
    payoutHold: false,
    contactPaused: false,
    decisionDirectToClient: false,
    sent: new Set(),
    timers: DEFAULT_PAYOUT_TIMERS[over.gated ? 'gpr' : 'bav'],
    // The 30 Oct 2026 flow (CompanyPension); GPR's v1.5 gate is below.
    gated: false,
    ...over,
  };
}

const emails = (a: PlannedAction[]) =>
  a.filter((x) => x.kind === 'email').map((x) => x.template);
const tasks = (a: PlannedAction[]) =>
  a.flatMap((x) => (x.kind === 'task' ? [x.task] : []));

describe('payout e-mail planner (spec acceptance checks)', () => {
  it('both items in either order: one E1A, no stale E1B', () => {
    const a = planPayoutActions(kase({ releases: [release()] }));
    expect(emails(a)).toEqual(['E1A']);
    const e1a = a[0] as Extract<PlannedAction, { kind: 'email' }>;
    expect(e1a).toMatchObject({
      key: 'E1:r1',
      marksInvitation: true,
      alsoKeys: ['RI:d1'],
    });
    // Sent once: a repeated event plans nothing new.
    expect(
      emails(
        planPayoutActions(
          kase({
            releases: [release({ invitedOn: '2026-11-03' })],
            sent: new Set(['E1:r1', 'RI:d1']),
          })
        )
      )
    ).toEqual([]);
  });

  it('decision only at day 10: admin task + E1B; nothing before', () => {
    expect(planPayoutActions(kase({ today: '2026-11-11' }))).toEqual([]);
    const a = planPayoutActions(kase({ today: '2026-11-12' }));
    expect(tasks(a)).toEqual(['missing_funds']);
    expect(emails(a)).toEqual(['E1B']);
  });

  it('decision only, review already done: admin only', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-12',
        decision: { ...decision, reviewOutcome: 'confirmed' },
      })
    );
    expect(tasks(a)).toEqual(['missing_funds']);
    expect(emails(a)).toEqual([]);
  });

  it('funds later: E1C after a completed review, E1A while it is open', () => {
    const done = planPayoutActions(
      kase({
        today: '2026-11-15',
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [release({ fundsRecordedOn: '2026-11-15' })],
        sent: new Set(['E1B:d1', 'RI:d1']),
      })
    );
    expect(emails(done)).toEqual(['E1C']);
    const open = planPayoutActions(
      kase({
        today: '2026-11-15',
        releases: [release({ fundsRecordedOn: '2026-11-15' })],
        sent: new Set(['E1B:d1', 'RI:d1']),
      })
    );
    expect(emails(open)).toEqual(['E1A']);
  });

  it('review due soon with funds missing: E1B at once and an admin alert', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-20',
        decision: { ...decision, atlaesReceivedAt: '2026-11-18' },
      })
    );
    expect(emails(a)).toEqual(['E1B']);
    expect(tasks(a)).toEqual(['review_late_document']);
  });

  it('funds only: EM at day 10, or at once when sent to the client directly', () => {
    const base = kase({ decision: null, releases: [release()] });
    expect(planPayoutActions(base)).toEqual([]);
    expect(
      emails(planPayoutActions({ ...base, decisionDirectToClient: true }))
    ).toEqual(['EM']);
    const day10 = planPayoutActions({ ...base, today: '2026-11-13' });
    expect(emails(day10)).toEqual(['EM']);
    expect(tasks(day10)).toEqual(['missing_decision']);
    // A client upload waits for admin verification: no further EM.
    expect(
      emails(
        planPayoutActions({ ...base, today: '2026-11-13', pendingUpload: true })
      )
    ).toEqual([]);
  });

  it('review done or issue reported: no further review requests', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-23',
        decision: { ...decision, reviewOutcome: 'disputed' },
        releases: [release({ invitedOn: '2026-11-03' })],
        sent: new Set(['E1:r1', 'RI:d1', 'E2:r1:7']),
      })
    );
    expect(emails(a)).toEqual(['E2C']);
  });

  it('reminders on day 7 and 14; one combined E2A when E2B is also due', () => {
    const sent = new Set(['E1:r1', 'RI:d1']);
    const day7 = planPayoutActions(
      kase({
        today: '2026-11-10',
        releases: [release({ invitedOn: '2026-11-03' })],
        sent,
      })
    );
    expect(emails(day7)).toEqual(['E2A']);
    const day14 = planPayoutActions(
      kase({
        today: '2026-11-22',
        decision: { ...decision, reviewBy: '2026-11-24' },
        releases: [release({ invitedOn: '2026-11-08' })],
        sent: new Set([...sent, 'E2:r1:7']),
      })
    );
    expect(emails(day14)).toEqual(['E2A']);
    expect(
      (day14[0] as Extract<PlannedAction, { kind: 'email' }>).alsoKeys
    ).toContain('E2B:d1');
  });

  it('review reminder E2B three days before the due date', () => {
    const a = planPayoutActions(
      kase({ today: '2026-11-22', sent: new Set(['E1B:d1', 'RI:d1']) })
    );
    expect(emails(a)).toEqual(['E2B']);
  });

  it('overdue review: urgent admin task, never a past-date reminder', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-26',
        sent: new Set(['E1B:d1', 'RI:d1', 'E2B:d1']),
      })
    );
    expect(emails(a)).toEqual([]);
    expect(a).toContainEqual(
      expect.objectContaining({ task: 'review_overdue', urgent: true })
    );
  });

  it('client unavailable: no routine reminders, deadline alerts stay', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-26',
        contactPaused: true,
        releases: [release({ invitedOn: '2026-11-10' })],
        sent: new Set(['E1:r1', 'RI:d1']),
      })
    );
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toEqual(['review_overdue']);
  });

  it('after a pause only the latest reminder goes; earlier ones settle', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-11-20',
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [release({ invitedOn: '2026-11-03' })],
        sent: new Set(['E1:r1', 'RI:d1']),
      })
    );
    expect(a).toEqual([
      expect.objectContaining({
        template: 'E2C',
        key: 'E2:r1:14',
        alsoKeys: ['E2:r1:7'],
      }),
    ]);
  });

  it('payout hold: no invitation or payout reminders', () => {
    expect(
      emails(
        planPayoutActions(kase({ payoutHold: true, releases: [release()] }))
      )
    ).toEqual([]);
  });

  it('30 days without a signature: personal follow-up, reminders stop', () => {
    const a = planPayoutActions(
      kase({
        today: '2026-12-03',
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [release({ invitedOn: '2026-11-03' })],
        sent: new Set(['E1:r1', 'E2:r1:7', 'E2:r1:14']),
      })
    );
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toEqual(['no_signature']);
  });

  it('signed and queued: E3 once', () => {
    const signed = release({ status: 'signed', queued: true });
    expect(emails(planPayoutActions(kase({ releases: [signed] })))).toEqual([
      'E3',
    ]);
    expect(
      emails(
        planPayoutActions(
          kase({ releases: [signed], sent: new Set(['E3:r1']) })
        )
      )
    ).toEqual([]);
  });

  it('weekend own-bank payment: E4A on Monday', () => {
    // 2026-11-07 is a Saturday.
    const paid = release({
      status: 'signed',
      queued: true,
      clientLinePaidOn: '2026-11-07',
    });
    const sent = new Set(['E3:r1']);
    expect(
      emails(
        planPayoutActions(kase({ today: '2026-11-08', releases: [paid], sent }))
      )
    ).toEqual([]);
    expect(
      emails(
        planPayoutActions(kase({ today: '2026-11-09', releases: [paid], sent }))
      )
    ).toEqual(['E4A']);
  });

  it('TransferMate funding alone never sends E4B; incomplete record → task', () => {
    const funded = release({
      status: 'signed',
      route: 'B',
      queued: true,
      clientLinePaidOn: '2026-11-09',
      onward: {
        transferDate: '2026-11-10',
        hasReceipt: false,
        expectedArrival: '2026-11-12',
      },
    });
    const a = planPayoutActions(
      kase({
        today: '2026-11-10',
        releases: [funded],
        sent: new Set(['E3:r1']),
      })
    );
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toEqual(['transfer_record_incomplete']);
    const done = planPayoutActions(
      kase({
        today: '2026-11-10',
        releases: [
          { ...funded, onward: { ...funded.onward, hasReceipt: true } },
        ],
        sent: new Set(['E3:r1']),
      })
    );
    expect(emails(done)).toEqual(['E4B']);
  });

  it('E5 two working days after the expected arrival, review invited once', () => {
    const r = release({
      status: 'signed',
      route: 'B',
      queued: true,
      clientLinePaidOn: '2026-11-09',
      onward: {
        transferDate: '2026-11-10',
        hasReceipt: true,
        expectedArrival: '2026-11-12',
      },
    });
    const sent = new Set(['E3:r1', 'E4:r1']);
    expect(
      emails(
        planPayoutActions(kase({ today: '2026-11-13', releases: [r], sent }))
      )
    ).toEqual([]);
    const a = planPayoutActions(
      kase({ today: '2026-11-16', releases: [r], sent })
    );
    expect(a).toEqual([
      expect.objectContaining({
        template: 'E5',
        inviteReview: true,
        alsoKeys: ['REVIEWINV:c1'],
      }),
    ]);
    // A later additional payout does not repeat the review invitation.
    const again = planPayoutActions(
      kase({
        today: '2026-11-16',
        releases: [{ ...r, id: 'r2' }],
        sent: new Set(['E3:r2', 'E4:r2', 'REVIEWINV:c1']),
      })
    );
    expect(again[0]).toMatchObject({ template: 'E5', inviteReview: false });
  });

  it('payment not received: investigation, no E5', () => {
    const r = release({
      status: 'signed',
      queued: true,
      clientLinePaidOn: '2026-11-09',
      expectedArrival: '2026-11-10',
      receiptStatus: 'not_received',
    });
    const a = planPayoutActions(
      kase({
        today: '2026-11-20',
        releases: [r],
        sent: new Set(['E3:r1', 'E4:r1']),
      })
    );
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toEqual(['payment_not_received']);
  });

  it('direct payment without an arrival estimate leaves E5 unscheduled', () => {
    const r = release({
      status: 'signed',
      queued: true,
      clientLinePaidOn: '2026-11-09',
    });
    expect(
      emails(
        planPayoutActions(
          kase({
            today: '2026-12-20',
            releases: [r],
            sent: new Set(['E3:r1', 'E4:r1']),
          })
        )
      )
    ).toEqual([]);
  });

  it('adds working days across a weekend and a closed day', () => {
    expect(addWorkingDays('2026-11-06', 2, NO_CLOSURES)).toBe('2026-11-10');
    expect(addWorkingDays('2026-11-06', 2, new Set(['2026-11-09']))).toBe(
      '2026-11-11'
    );
  });

  it('expects the money, and asks for it, later when we are closed', () => {
    const asked = (today: string, closures?: Set<string>) =>
      planPayoutActions(
        kase({
          today,
          closures,
          timers: {
            ...DEFAULT_PAYOUT_TIMERS.bav,
            directArrivalWorkingDays: 2,
            arrivalCheckWorkingDays: 1,
          },
          releases: [
            release({
              status: 'signed',
              route: 'A',
              clientLinePaidOn: '2026-11-06',
            }),
          ],
          sent: new Set(['E4:r1']),
        })
      ).some((a) => a.kind === 'email' && a.template === 'E5');
    // Friday, two working days (Tuesday), then one more.
    expect(asked('2026-11-10')).toBe(false);
    expect(asked('2026-11-11')).toBe(true);
    const closed = new Set(['2026-11-09', '2026-11-11']);
    expect(asked('2026-11-12', closed)).toBe(false);
    expect(asked('2026-11-13', closed)).toBe(true);
  });
});

describe('GPR readiness gate (refund decision & payout release v1.5)', () => {
  const gpr = (over: Partial<PlannerCase> = {}) =>
    kase({ gated: true, ...over });
  // Working-day rules: payout-flow/refund-documents.test.ts.
  const refundTask = (task: 'missing_decision' | 'missing_funds') => ({
    key: `${task}:x`,
    releaseId: null,
    task,
    title: '',
    detail: '',
    escalate: false,
  });

  it('funds only: no client e-mail, ever; staff get the missing-decision task', () => {
    const a = planPayoutActions(
      gpr({
        decision: null,
        today: '2026-11-20',
        releases: [release({ matched: false })],
        refundTasks: [refundTask('missing_decision')],
      })
    );
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toEqual(['missing_decision']);
  });

  it('funds only, decision known to have gone to the client: still no EM', () => {
    const a = planPayoutActions(
      gpr({
        decision: null,
        decisionDirectToClient: true,
        releases: [release({ matched: false })],
      })
    );
    expect(emails(a)).toEqual([]);
  });

  it('decision only: no review-only e-mail, even when the review date is near', () => {
    const a = planPayoutActions(
      gpr({
        today: '2026-11-20',
        releases: [],
        refundTasks: [refundTask('missing_funds')],
      })
    );
    expect(emails(a)).toEqual([]);
    // The review date is renewed when the payout opens, so it is not late.
    expect(tasks(a)).toEqual(['missing_funds']);
  });

  it('both present but not matched (mismatch, no amount): zero invitations', () => {
    const a = planPayoutActions(
      gpr({ releases: [release({ matched: false })] })
    );
    expect(emails(a)).toEqual([]);
  });

  it('matched: exactly one combined invitation E1R per release', () => {
    const a = planPayoutActions(gpr({ releases: [release()] }));
    expect(emails(a)).toEqual(['E1R']);
    const inv = a.find((x) => x.kind === 'email')!;
    expect(inv.key).toBe('E1:r1');
    expect(inv.kind === 'email' && inv.marksInvitation).toBe(true);
    const again = planPayoutActions(
      gpr({ releases: [release()], sent: new Set(['E1:r1']) })
    );
    expect(emails(again)).toEqual([]);
  });

  it('a hold after a click of the firm does not speak of another account', () => {
    const detail = (reported: boolean) => {
      const a = planPayoutActions(
        gpr({
          releases: [
            release({
              status: 'signed',
              hold: { step: 'reopen', since: '2026-11-03', reported },
            }),
          ],
        })
      ).find((x) => x.kind === 'task' && x.task === 'bank_change_hold');
      return a?.kind === 'task' ? a.detail : null;
    };
    expect(detail(false)).toContain('asked for another account');
    expect(detail(true)).toContain('marked a stopped transfer as sent');
    expect(detail(true)).not.toContain('account');
  });

  it('matched but internal checks open (no invoice yet) or on hold: waits', () => {
    expect(
      emails(
        planPayoutActions(gpr({ releases: [release({ signable: false })] }))
      )
    ).toEqual([]);
    expect(
      emails(
        planPayoutActions(gpr({ payoutHold: true, releases: [release()] }))
      )
    ).toEqual([]);
  });

  it('signing paused: no invitation, signing reminder or follow-up task', () => {
    const at = (over: Partial<PlannerCase>) =>
      planPayoutActions(gpr({ signingPaused: true, ...over }));
    expect(emails(at({ releases: [release()] }))).toEqual([]);
    const invited = {
      releases: [release({ invitedOn: '2026-11-03' })],
      sent: new Set(['E1:r1', 'RI:d1']),
    };
    expect(emails(at({ ...invited, today: '2026-11-10' }))).toEqual([]);
    expect(tasks(at({ ...invited, today: '2026-12-10' }))).not.toContain(
      'no_signature'
    );
    // CompanyPension has no readiness gate but the same signature.
    expect(emails(at({ releases: [release()], gated: false }))).toEqual([]);
  });

  it('signed, but gone from the SummitFX portal: a task without mail', () => {
    const plan = planPayoutActions(
      gpr({
        releases: [release({ status: 'signed', route: 'B' })],
        dispatchByPortal: true,
        portalStopped: [{ releaseId: 'r1', causes: ['withdrawn'] }],
      })
    );
    expect(plan).toContainEqual(
      expect.objectContaining({
        task: 'ended_claim_payout',
        releaseId: 'r1',
        inAppOnly: true,
        detail: expect.stringMatching(/withdrew.*must not send it/),
      })
    );
  });

  it('ended case: one staff task, invited or not, instead of silence', () => {
    const at = (over: Partial<PlannerCase>) =>
      planPayoutActions(
        gpr({ signingPaused: true, endedCauses: ['rejected'], ...over })
      );
    const plan = at({ releases: [release()] });
    expect(emails(plan)).toEqual([]);
    expect(tasks(plan)).toContain('ended_claim_payout');
    const late = at({
      today: '2026-12-13',
      releases: [release({ invitedOn: '2026-11-03' })],
      sent: new Set(['E1:r1', 'RI:d1']),
    });
    expect(tasks(late)).toContain('ended_claim_payout');
    expect(tasks(late)).not.toContain('no_signature');
    // The review is not asked for either: no reminder, no overdue task.
    expect(tasks(late)).not.toContain('review_overdue');
    const reviewDue = (over: Partial<PlannerCase>) =>
      emails(
        planPayoutActions(
          gpr({
            today: '2026-11-22',
            releases: [release({ invitedOn: '2026-11-21' })],
            sent: new Set(['E1:r1', 'RI:d1']),
            ...over,
          })
        )
      );
    expect(reviewDue({ signingPaused: true })).toEqual(['E2B']);
    expect(
      reviewDue({ signingPaused: true, endedCauses: ['rejected'] })
    ).toEqual([]);
    for (const quiet of [
      { releases: [release({ matched: false })] },
      { releases: [release()], endedCauses: [] },
      { releases: [release()], gated: false },
    ])
      expect(tasks(at(quiet))).not.toContain('ended_claim_payout');
  });

  it('reminders after the invitation use E2R, never the escrow wording', () => {
    const a = planPayoutActions(
      gpr({
        today: '2026-11-10',
        releases: [release({ invitedOn: '2026-11-03' })],
        sent: new Set(['E1:r1', 'RI:d1']),
      })
    );
    expect(emails(a)).toEqual(['E2R']);
  });

  describe('signing reminders on days 3, 7 and 14, follow-up on day 21', () => {
    const invited = '2026-11-06'; // a Friday
    const run = (
      today: string,
      r: Partial<PlannerRelease> = {},
      sent: string[] = [],
      over: Partial<PlannerCase> = {}
    ) => {
      const a = planPayoutActions(
        gpr({
          today,
          decision: { ...decision, reviewOutcome: 'confirmed' },
          releases: [release({ invitedOn: invited, ...r })],
          sent: new Set(['E1:r1', 'RI:d1', ...sent]),
          ...over,
        })
      );
      return [...emails(a), ...tasks(a)];
    };

    it('one mail per step, the first one is the gentle one', () => {
      expect(run('2026-11-08')).toEqual([]);
      expect(run('2026-11-09')).toEqual(['E2G']); // Monday
      expect(run('2026-11-12', {}, ['E2:r1:3'])).toEqual([]);
      expect(run('2026-11-13', {}, ['E2:r1:3'])).toEqual(['E2R']);
      expect(run('2026-11-20', {}, ['E2:r1:3', 'E2:r1:7'])).toEqual(['E2R']);
      const all = ['E2:r1:3', 'E2:r1:7', 'E2:r1:14'];
      expect(run('2026-11-26', {}, all)).toEqual([]);
      // Day 21: staff only, no fourth mail.
      expect(run('2026-11-27', {}, all)).toEqual(['no_signature']);
      // Missed days are never sent in a row.
      expect(run('2026-11-20')).toEqual(['E2R']);
    });

    it('waits while the client could not sign or must not be contacted', () => {
      for (const over of [
        { payoutHold: true },
        { contactPaused: true },
        { signingPaused: true },
      ]) {
        expect(run('2026-11-09', {}, [], over)).toEqual([]);
        expect(run('2026-11-27', {}, [], over)).toEqual([]);
      }
      expect(run('2026-11-27', { signable: false })).toEqual([]);
      expect(
        run('2026-11-27', { status: 'signed', signedOn: '2026-11-26' })
      ).not.toContain('no_signature');
    });

    it('clients invited before the change keep days 7, 14 and 30', () => {
      const old = { oldReminders: true };
      expect(run('2026-11-09', old)).toEqual([]);
      expect(run('2026-11-13', old)).toEqual(['E2R']);
      expect(run('2026-11-27', old, ['E2:r1:7', 'E2:r1:14'])).toEqual([]);
      expect(run('2026-12-06', old, ['E2:r1:7', 'E2:r1:14'])).toEqual([
        'no_signature',
      ]);
    });

    it('a new instruction after a bank change has its own reminders', () => {
      const all = ['E2:r1:3', 'E2:r1:7', 'E2:r1:14'];
      const again = { version: 2 };
      // Not invited a second time, reminded from the day it was reopened.
      expect(run('2026-11-07', again)).toEqual([]);
      expect(run('2026-11-09', again, all)).toEqual(['E2G']);
      expect(run('2026-11-09', again, [...all, 'E2:r1:v2:3'])).toEqual([]);
    });
  });

  it('the ten-day values of CompanyPension change nothing for GPR', () => {
    const plan = (days: number, gated: boolean, over: Partial<PlannerCase>) =>
      planPayoutActions(
        kase({
          gated,
          today: '2026-11-10',
          ...over,
          timers: {
            ...kase().timers,
            missingFundsDays: days,
            missingDecisionDays: days,
          },
        })
      );
    // Decision without funds, and funds without a decision.
    for (const over of [
      { decision, releases: [] },
      { decision: null, releases: [release({ matched: false })] },
    ] as Partial<PlannerCase>[]) {
      expect(plan(0, true, over)).toEqual(plan(90, true, over));
      expect(plan(0, false, over)).not.toEqual(plan(90, false, over));
    }
  });

  it('E2R after a completed review asks only for the signature', () => {
    const a = planPayoutActions(
      gpr({
        today: '2026-11-10',
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [release({ invitedOn: '2026-11-03' })],
        sent: new Set(['E1:r1', 'RI:d1']),
      })
    );
    const r = a.find((x) => x.kind === 'email');
    expect(r && r.kind === 'email' && r.template).toBe('E2R');
    expect(r && r.kind === 'email' && r.reviewDone).toBe(true);
  });
});

describe('formal objection deadline alerts (spec v1.5)', () => {
  const at = (
    formal: PlannerCase['decision'] extends infer D
      ? D extends { formal: infer F }
        ? F
        : never
      : never,
    over: Partial<PlannerCase> = {}
  ) =>
    planPayoutActions(
      kase({ gated: true, decision: { ...decision, formal }, ...over })
    );

  it('unverified: urgent alert at once, with no funds and no client e-mail', () => {
    const a = at({ status: 'unverified', date: null });
    expect(emails(a)).toEqual([]);
    expect(a).toEqual([
      expect.objectContaining({
        task: 'deadline_unverified',
        key: 'deadline_unverified:d1',
        urgent: true,
      }),
    ]);
  });

  it('verified: alerts from 14 days before, not earlier', () => {
    // today is 2026-11-03
    expect(tasks(at({ status: 'verified', date: '2026-11-18' }))).toEqual([]);
    expect(tasks(at({ status: 'verified', date: '2026-11-17' }))).toEqual([
      'deadline_short',
    ]);
  });

  it('passed: alerts; a hold or contact pause never delays it', () => {
    expect(
      tasks(
        at(
          { status: 'passed', date: '2026-11-01' },
          { payoutHold: true, contactPaused: true }
        )
      )
    ).toEqual(['deadline_passed']);
  });

  it('stays on while the client disputes, ends once confirmed', () => {
    const formal = { status: 'verified', date: '2026-11-10' } as const;
    const outcome = (reviewOutcome: 'confirmed' | 'disputed') =>
      tasks(at(formal, { decision: { ...decision, formal, reviewOutcome } }));
    expect(outcome('disputed')).toEqual(['deadline_short']);
    expect(outcome('confirmed')).toEqual([]);
  });

  it('GPR review is not overdue while the client cannot open it', () => {
    const late = { today: '2026-12-01' };
    const formal = { status: 'verified', date: '2027-01-15' } as const;
    expect(
      tasks(at(formal, { ...late, releases: [release({ matched: false })] }))
    ).not.toContain('review_overdue');
    expect(tasks(at(formal, { ...late, releases: [release()] }))).toContain(
      'review_overdue'
    );
  });
});

describe('GPR after the signature (spec v1.5, screens 5 and 6)', () => {
  const signed = (over: Partial<PlannerRelease> = {}) =>
    release({
      status: 'signed',
      signedOn: '2026-12-02',
      queued: true,
      ...over,
    });
  const at = (
    today: string,
    r: Partial<PlannerRelease>,
    sent: string[] = ['E3:r1'],
    over: Partial<PlannerCase> = {}
  ) =>
    planPayoutActions(
      kase({
        gated: true,
        today,
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [signed(r)],
        sent: new Set(sent),
        ...over,
      })
    );

  it('receipt at once, also when the queue is not filled yet', () => {
    expect(emails(at('2026-12-02', { queued: false }, []))).toEqual(['E3R']);
    // A payout signed long before this flow gets no late receipt.
    expect(emails(at('2026-12-14', {}, []))).toEqual([]);
  });

  it('a delay known before the signature is in the receipt, not repeated', () => {
    const [a] = at('2026-12-02', { delayUpdateBy: '2026-12-20' }, []);
    expect(a).toMatchObject({
      template: 'E3R',
      alsoKeys: ['ED:r1:2026-12-20'],
    });
    expect(
      at('2026-12-16', { delayUpdateBy: '2026-12-20' }, [
        'E3:r1',
        'ED:r1:2026-12-20',
      ])
    ).toEqual([]);
  });

  it('closures move day 8 and day 10', () => {
    const closures = new Set(['2026-12-08']);
    expect(tasks(at('2026-12-14', {}))).toEqual(['preparation_check']);
    expect(tasks(at('2026-12-14', {}, ['E3:r1'], { closures }))).toEqual([]);
    expect(tasks(at('2026-12-16', {}))).toEqual(['delay_update_due']);
    expect(tasks(at('2026-12-16', {}, ['E3:r1'], { closures }))).toEqual([
      'preparation_check',
    ]);
  });

  it('warns early when the queue plans the transfer too late', () => {
    expect(tasks(at('2026-12-03', { forecastOn: '2026-12-16' }))).toEqual([]);
    expect(tasks(at('2026-12-03', { forecastOn: '2026-12-17' }))).toEqual([
      'preparation_check',
    ]);
  });

  it('confirmation already published at dispatch: that notice only', () => {
    const [a, ...rest] = at('2026-12-07', {
      clientLinePaidOn: '2026-12-07',
      confirmed: true,
    });
    expect(rest).toEqual([]);
    expect(a).toMatchObject({
      template: 'E4R',
      key: 'E4:r1',
      alsoKeys: ['E4D:r1'],
    });
  });

  it('v1.6: each published proof of payment is e-mailed once', () => {
    const r = {
      clientLinePaidOn: '2026-12-07',
      summary: 'ready' as const,
      receiptStatus: 'not_received' as const,
      proofs: ['c1'],
    };
    expect(emails(at('2026-12-09', r, ['E3:r1', 'E4:r1']))).toEqual(['EP']);
    expect(emails(at('2026-12-09', r, ['E3:r1', 'E4:r1', 'PP:c1']))).toEqual(
      []
    );
  });

  it('v1.6: one e-mail as soon as the summary is saved, none before', () => {
    const r = { clientLinePaidOn: '2026-12-05' };
    // Saturday: no summary yet → staff task, no e-mail.
    expect(emails(at('2026-12-05', r))).toEqual([]);
    expect(tasks(at('2026-12-05', r))).toEqual(['summary_pending']);
    expect(tasks(at('2026-12-05', { ...r, summary: 'failed' }))).toEqual([
      'summary_pending',
    ]);
    // Saved: E4S at once, even on a Saturday; the task is gone.
    const ready = at('2026-12-05', { ...r, summary: 'ready' });
    expect(ready).toEqual([
      expect.objectContaining({ template: 'E4S', key: 'E4:r1' }),
    ]);
    // Never twice.
    expect(
      at('2026-12-07', { ...r, summary: 'ready' }, ['E3:r1', 'E4:r1'])
    ).toEqual([]);
  });

  it('arrival check without a review request; thanks once confirmed', () => {
    const r = {
      clientLinePaidOn: '2026-12-07',
      expectedArrival: '2026-12-09',
      confirmed: true,
    };
    const sent = ['E3:r1', 'E4:r1', 'E4D:r1'];
    expect(at('2026-12-11', r, sent)).toEqual([
      expect.objectContaining({ template: 'E5', inviteReview: false }),
    ]);
    const done = {
      ...r,
      receiptStatus: 'confirmed' as const,
      receiptStatusOn: '2026-12-10',
    };
    expect(at('2026-12-10', done, sent)).toEqual([
      expect.objectContaining({
        template: 'E5',
        key: 'E5T:r1',
        inviteReview: true,
        alsoKeys: ['E5:r1', 'REVIEWINV:c1'],
      }),
    ]);
    // The review invitation takes over from its start date on, and the
    // thank-you is for those who get none.
    const from = (day: string) =>
      at('2026-12-10', done, sent, { reviewInvitationsFrom: day })[0];
    expect(from('2026-12-11')).toMatchObject({ inviteReview: true });
    expect(from('2026-12-10')).toMatchObject({
      key: 'E5T:r1',
      unlessInvited: true,
      alsoKeys: ['E5:r1'],
    });
    expect(from('2026-12-10')).not.toHaveProperty('inviteReview');
    // Answers from before this flow are not thanked weeks later.
    expect(at('2026-12-30', done, sent)).toEqual([]);
  });

  it('payouts of the 30 Oct flow already announced stay quiet', () => {
    expect(
      at('2026-12-21', { clientLinePaidOn: '2026-12-07' }, [
        'E3:r1',
        'E4:r1',
        'E5:r1',
        'REVIEWINV:c1',
      ])
    ).toEqual([]);
  });
});

describe('first run on cases from before v1.5', () => {
  const late = {
    ...decision,
    decisionDate: '2026-10-20',
    formal: { status: 'unverified', date: null },
  } as unknown as PlannerCase['decision'];
  const of = (a: PlannedAction[]) => ({
    tasks: a.flatMap((x) => (x.kind === 'task' ? [x.task] : [])),
    mails: a.flatMap((x) => (x.kind === 'email' ? [x.template] : [])),
  });
  const gpr = (over: Partial<PlannerCase>) =>
    of(planPayoutActions(kase({ gated: true, decision: late, ...over })));

  it('no deadline alert once the case is closed or the payout signed', () => {
    expect(gpr({}).tasks).toContain('deadline_unverified');
    expect(gpr({ closed: true }).tasks).not.toContain('deadline_unverified');
    const signed = { status: 'signed', signedOn: '2026-11-20' } as const;
    const at = (r: Partial<PlannerRelease>) =>
      gpr({ today: '2026-12-21', releases: [release({ ...signed, ...r })] });
    expect(at({ decisionId: 'd1' }).tasks).not.toContain('deadline_unverified');
    expect(at({ decisionId: null }).tasks).not.toContain('deadline_unverified');
    // A further decision after that payout has its own deadline.
    expect(at({ decisionId: 'd0' }).tasks).toContain('deadline_unverified');
    expect(at({ signedOn: '2026-10-30' }).tasks).toContain(
      'deadline_unverified'
    );
  });

  it('no review reminder while the decision is closed to the client', () => {
    const over = { today: '2026-11-23', sent: new Set(['RI:d1']) };
    expect(gpr(over).mails).not.toContain('E2B');
    expect(
      gpr({ ...over, releases: [release({ decisionId: 'd1' })] }).mails
    ).toContain('E1R');
  });

  it('no signature reminder for a release held for staff', () => {
    const at = (r: Partial<PlannerRelease>) =>
      gpr({
        today: '2026-12-10',
        sent: new Set(['E1:r1', 'RI:d1']),
        releases: [release({ invitedOn: '2026-12-02', ...r })],
      }).mails;
    expect(at({})).toEqual(['E2R']);
    expect(at({ signable: false })).toEqual([]);
    expect(at({ matched: false })).toEqual([]);
  });

  it('v1.6: no notice without a summary, the staff task stays', () => {
    const at = (today: string, r: Partial<PlannerRelease> = {}) =>
      gpr({
        today,
        sent: new Set(['E3:r1']),
        releases: [
          release({
            status: 'signed',
            signedOn: '2026-11-20',
            decisionId: 'd1',
            route: 'B',
            onward: {
              transferDate: '2026-12-01',
              hasReceipt: false,
              expectedArrival: null,
            },
            ...r,
          }),
        ],
      });
    expect(at('2026-12-15').mails).toEqual([]);
    expect(at('2026-12-16').tasks).toContain('summary_pending');
    expect(at('2026-12-16', { summary: 'ready' }).mails).toEqual(['E4S']);
    expect(
      at('2026-12-02', {
        receiptStatus: 'confirmed',
        receiptStatusOn: '2026-11-01',
      }).mails
    ).toEqual([]);
  });
});

describe('payouts from before the update (older.ts)', () => {
  const older = (since: string | null, onHold = false) => ({ since, onHold });
  const unsigned = (over: Partial<PlannerCase>) =>
    planPayoutActions(
      kase({
        gated: true,
        decision: { ...decision, reviewOutcome: 'confirmed' },
        releases: [release({ invitedOn: '2026-11-06', decisionId: 'd1' })],
        sent: new Set(['E1:r1', 'RI:d1']),
        today: '2026-12-20',
        ...over,
      })
    );
  const signed = (over: Partial<PlannerRelease>, c: Partial<PlannerCase>) =>
    emails(
      planPayoutActions(
        kase({
          gated: true,
          decision: { ...decision, reviewOutcome: 'confirmed' },
          releases: [
            release({
              status: 'signed',
              invitedOn: '2026-11-06',
              signedOn: '2026-11-10',
              ...over,
            }),
          ],
          older: older('2026-11-12'),
          ...c,
        })
      )
    );

  it('one reminder to sign stays due after the follow-up day', () => {
    // Follow-up day 27 Nov; the update came before it.
    const a = unsigned({ older: older('2026-11-12') });
    expect(emails(a)).toEqual(['E2R']);
    expect(tasks(a)).toContain('no_signature');
    const mail = a.find((x) => x.kind === 'email');
    expect(mail).toMatchObject({
      key: 'E2:r1:14',
      alsoKeys: expect.any(Array),
    });
    // Sent once, and never two.
    expect(
      emails(
        unsigned({
          older: older('2026-11-12'),
          sent: new Set(['E1:r1', 'RI:d1', 'E2:r1:14']),
        })
      )
    ).toEqual([]);
  });

  it('but not where the hold kept nothing back', () => {
    expect(emails(unsigned({}))).toEqual([]);
    expect(emails(unsigned({ older: older('2026-11-27') }))).toEqual([]);
    expect(emails(unsigned({ older: older(null) }))).toEqual([]);
  });

  it('staff read in the task that the reminder is on hold', () => {
    const detail = (over: Partial<PlannerCase>, kind: string) => {
      const t = unsigned(over).find(
        (x) => x.kind === 'task' && x.task === kind
      );
      return t?.kind === 'task' ? t.detail : null;
    };
    const held = { older: older('2026-11-12', true) };
    expect(detail(held, 'no_signature')).toContain('are on hold');
    expect(detail({}, 'no_signature')).not.toContain('on hold');
    const open = { decision: { ...decision, reviewOutcome: null } };
    expect(detail({ ...held, ...open }, 'review_overdue')).toContain(
      'no reminder by e-mail'
    );
    expect(detail(open, 'review_overdue')).not.toContain('on hold');
  });

  it('no reminder to check the decision after its date', () => {
    const a = unsigned({
      older: older('2026-11-12'),
      decision: { ...decision, reviewOutcome: null },
      sent: new Set(['E1:r1', 'RI:d1', 'E2:r1:14']),
    });
    expect(emails(a)).toEqual([]);
    expect(tasks(a)).toContain('review_overdue');
  });

  it('the request to check the decision never names a day that is over', () => {
    const at = (today: string) =>
      planPayoutActions(kase({ today, older: older('2026-11-12') })).find(
        (x) => x.kind === 'email'
      );
    expect(at('2026-11-20')).toMatchObject({
      template: 'E1B',
      reviewOverdue: false,
    });
    expect(at('2026-12-20')).toMatchObject({
      template: 'E1B',
      reviewOverdue: true,
    });
  });

  it('receipt, thank-you and delay update end; payment and question do not', () => {
    const late = { today: '2026-12-20' };
    expect(signed({}, { today: '2026-11-12' })).toEqual(['E3R']);
    expect(signed({}, late)).toEqual([]);
    expect(signed({ delayUpdateBy: '2026-11-20' }, late)).toEqual([]);
    const paid = { clientLinePaidOn: '2026-11-13', summary: 'ready' } as const;
    expect(signed(paid, late)).toEqual(['E4S']);
    const told = { ...late, sent: new Set(['E4:r1']) };
    expect(signed({ ...paid, expectedArrival: '2026-11-16' }, told)).toEqual([
      'E5',
    ]);
    const thanks = (receiptStatusOn: string) =>
      signed({ ...paid, receiptStatus: 'confirmed', receiptStatusOn }, told);
    expect(thanks('2026-12-15')).toEqual(['E5']);
    expect(thanks('2026-12-01')).toEqual([]);
  });
});
