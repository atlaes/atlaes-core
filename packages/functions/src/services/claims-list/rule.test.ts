/** The rule that puts a claim in one view of the Claims list. */
import { describe, expect, it } from 'vitest';
import {
  A1002_PAPER,
  placeClaim,
  type ClaimFacts,
  type MoneyFacts,
  type RejectionFacts,
  type ReleaseFacts,
} from './rule';

const today = '2027-03-10';
const money = (over: Partial<MoneyFacts> = {}): MoneyFacts => ({
  decisionOn: null,
  fundsOn: null,
  missing: null,
  release: null,
  caseHold: null,
  alerts: 0,
  ...over,
});
const release = (over: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  matched: true,
  signedOn: '2027-03-01',
  method: 'SEPA',
  transfer: 'not_sent',
  held: null,
  returned: false,
  ...over,
});
const rejection = (over: Partial<RejectionFacts> = {}): RejectionFacts => ({
  state: 'recorded',
  reason: 'waiting_period',
  nextAction: 'refer',
  resubmitFrom: null,
  decisionDate: '2027-02-01',
  disposition: null,
  objectionDeadline: null,
  objection: null,
  blocksRefiling: null,
  ...over,
});
const facts = (over: Partial<ClaimFacts> = {}): ClaimFacts => ({
  today,
  status: 'submitted',
  payoutOnly: false,
  caseType: 'drv_refund',
  route: 'law_firm',
  ended: null,
  eligibility: null,
  stopReason: null,
  submissionHold: null,
  reviewStatus: 'pending',
  fileFrom: null,
  missingPapers: [],
  identity: 'open',
  identityOpensOn: null,
  requests: [],
  correction: null,
  stopped: false,
  releasedOn: null,
  downloadedOn: null,
  releasedAgain: false,
  postedOn: null,
  sentUndated: false,
  lettershopUnclear: false,
  answered: false,
  providerPaid: false,
  office: null,
  rejection: null,
  money: money(),
  reapplied: false,
  ...over,
});
const at = (over: Partial<ClaimFacts> = {}) => {
  const p = placeClaim(facts(over));
  return [p.view, p.stage, p.waitingOn];
};
const posted = {
  releasedOn: '2026-12-01',
  downloadedOn: '2026-12-02',
  postedOn: '2026-12-03',
};

describe('Preparation', () => {
  it('names the item and who owes it', () => {
    expect(at()).toEqual(['preparation', 'ATLAES check', 'atlaes']);
    expect(at({ reviewStatus: 'approved' })[1]).toBe('Ready for release');
    const papers = placeClaim(
      facts({
        missingPapers: ['A1002'],
        requests: [{ title: 'Passport', state: 'open' }],
      })
    );
    expect(papers).toMatchObject({
      stage: 'Documents needed',
      reason: 'A1002 · Passport',
      waitingOn: 'client',
    });
    expect(
      at({ requests: [{ title: 'Passport', state: 'received' }] })
    ).toEqual(['preparation', 'Check what the client sent', 'atlaes']);
    expect(at({ reviewStatus: 'changes_requested' })).toEqual([
      'preparation',
      'Correction requested',
      'client',
    ]);
    // Only the A1002, with its step open: the words of the handover.
    for (const identity of ['open', null] as const)
      expect(
        placeClaim(facts({ missingPapers: [A1002_PAPER], identity }))
      ).toMatchObject({
        view: 'preparation',
        stage: 'Identity confirmation pending',
        reason: A1002_PAPER,
        waitingOn: 'client',
      });
    expect(
      at({
        missingPapers: [A1002_PAPER],
        requests: [{ title: 'Passport', state: 'open' }],
      })[1]
    ).toBe('Documents needed');
    expect(at({ eligibility: 'requested' })[1]).toBe(
      'Eligibility being reviewed'
    );
    expect(at({ submissionHold: 'manual_submission_required' })[1]).toBe(
      'On hold'
    );
  });

  it('holds a released case for a correction there, not with Vividius', () => {
    const p = placeClaim(
      facts({
        releasedOn: '2027-03-01',
        downloadedOn: '2027-03-02',
        stopped: true,
        correction: { reason: 'Wrong name', askFirm: true },
      })
    );
    expect(p).toMatchObject({
      view: 'preparation',
      stage: 'On hold for a correction',
      waitingOn: 'law_firm',
    });
    expect(p.reason).toContain('Wrong name');
  });
});

describe('Waiting for eligibility', () => {
  const fileFrom = '2027-08-01';
  it('keeps an order until its filing date, with the A1002 work', () => {
    expect(at({ fileFrom, identity: 'waiting' })[0]).toBe('eligibility');
    expect(at({ fileFrom, identity: 'questions' })).toEqual([
      'eligibility',
      'Client to confirm their details',
      'client',
    ]);
    expect(at({ fileFrom, identity: 'review' })[2]).toBe('atlaes');
    expect(at({ fileFrom, missingPapers: [A1002_PAPER] })).toEqual([
      'eligibility',
      'Identity confirmation pending',
      'client',
    ]);
    // Ordered early, the step still closed.
    expect(
      at({ fileFrom, missingPapers: [A1002_PAPER], identity: 'waiting' })[1]
    ).toBe('Waiting for the filing date');
  });

  it('ends on the filing date itself', () => {
    expect(at({ fileFrom: today })[0]).toBe('preparation');
    expect(at({ fileFrom: '2027-03-11' })[0]).toBe('eligibility');
  });
});

describe('With Vividius and with DRV', () => {
  it('tells release, download and posting apart', () => {
    expect(at({ releasedOn: '2027-03-01' })).toEqual([
      'vividius',
      'Released, not downloaded',
      'law_firm',
    ]);
    expect(
      at({ releasedOn: '2027-03-01', downloadedOn: '2027-03-02' })[1]
    ).toBe('Downloaded, not posted');
    expect(at(posted)).toEqual([
      'office',
      'Waiting for the decision',
      'office',
    ]);
  });

  it('keeps a posted case with DRV during a correction', () => {
    expect(
      at({
        ...posted,
        stopped: true,
        correction: { reason: 'x', askFirm: false },
      })
    ).toEqual(['office', 'Correction after posting', 'atlaes']);
  });

  it('shows a rejection that is worked on, and one to be checked', () => {
    expect(at({ ...posted, rejection: rejection() })).toEqual([
      'office',
      'Rejected: decision being assessed',
      'atlaes',
    ]);
    expect(
      at({ ...posted, rejection: rejection({ state: 'possible' }) })[1]
    ).toBe('Possible rejection to check');
    expect(
      at({
        ...posted,
        rejection: rejection({ objection: 'submitted' }),
      })
    ).toEqual(['office', 'Objection submitted', 'office']);
    expect(
      at({ ...posted, rejection: rejection({ objection: 'resolved' }) })
    ).toEqual(['office', 'Objection decided', 'atlaes']);
  });

  it('moves a rejected case along to its new application', () => {
    const again = (resubmitFrom: string, over: Partial<ClaimFacts> = {}) =>
      at({
        ...posted,
        rejection: rejection({
          nextAction: 'schedule_resubmission',
          resubmitFrom,
        }),
        ...over,
      }).slice(0, 2);
    expect(again('2028-01-01')).toEqual([
      'eligibility',
      'Waiting for resubmission',
    ]);
    expect(again(today)).toEqual(['preparation', 'New application to prepare']);
    const released = {
      releasedOn: '2027-03-05',
      downloadedOn: null,
      releasedAgain: true,
    };
    expect(again(today, released)).toEqual([
      'vividius',
      'New application: released, not downloaded',
    ]);
    expect(again(today, { ...released, downloadedOn: '2027-03-06' })).toEqual([
      'vividius',
      'New application: downloaded, not posted',
    ]);
    // The old release is not a new one, and a direct claim is never there.
    expect(again(today)[0]).toBe('preparation');
    expect(again(today, { ...released, route: 'direct' })[0]).toBe(
      'preparation'
    );
    expect(
      again(today, { releasedOn: '2027-03-05', postedOn: '2027-03-06' })
    ).toEqual(['office', 'Waiting for the decision']);
  });
});

describe('the route', () => {
  it('a direct claim with old release dates is not with the firm', () => {
    expect(
      at({
        route: 'direct',
        releasedOn: '2027-03-01',
        downloadedOn: '2027-03-02',
      })
    ).toEqual(['preparation', 'To be submitted', 'atlaes']);
  });
});

describe('Payout customers', () => {
  it('are never in preparation, with the firm or with the office', () => {
    const nothing = ['payout', 'Payout customer', 'atlaes'];
    for (const over of [
      {},
      { status: 'processing', reviewStatus: null },
      { releasedOn: '2027-03-01' },
      posted,
      { fileFrom: '2027-08-01', identity: 'waiting' as const },
    ])
      expect(at({ payoutOnly: true, ...over })).toEqual(nothing);
    // With a payment it is a payout like any other, and it can end.
    expect(
      at({
        payoutOnly: true,
        money: money({ release: release({ signedOn: null }) }),
      })[1]
    ).toBe('Payment instruction (ZE) pending');
    expect(at({ payoutOnly: true, ended: 'completed' })[0]).toBe('closed');
  });
});

describe('Payout', () => {
  const pay = (over: Partial<MoneyFacts>, more: Partial<ClaimFacts> = {}) =>
    at({ ...posted, money: money(over), ...more });

  it('names the missing side', () => {
    const missing = (kind: 'decision' | 'payment' | 'reconcile') => ({
      missing: { kind, since: '2027-03-01', unverifiedUpload: false },
    });
    expect(pay(missing('decision'))[1]).toBe('Bescheid missing');
    expect(pay(missing('payment'))[1]).toBe('Funds missing');
    expect(pay(missing('reconcile'))[2]).toBe('atlaes');
  });

  it('follows the payment instruction and the transfer', () => {
    const r = (over: Partial<ReleaseFacts>) => pay({ release: release(over) });
    expect(r({ signedOn: null })).toEqual([
      'payout',
      'Payment instruction (ZE) pending',
      'client',
    ]);
    expect(r({})[1]).toBe('Awaiting Vividius transfer');
    expect(r({ transfer: 'part_sent', method: 'FX' })[1]).toBe(
      'Partially funded'
    );
    expect(r({ transfer: 'funding', method: 'FX' })[2]).toBe('summitfx');
    expect(r({ transfer: 'sent' })[1]).toBe('Transfer sent');
    expect(r({ transfer: 'not_received' })[1]).toBe('Under investigation');
    expect(r({ held: { reason: 'x' } })[1]).toBe('Payout on hold');
    expect(r({ returned: true, held: { reason: 'x' } })[1]).toBe(
      'Payment came back'
    );
    expect(r({ transfer: 'done' })[1]).toBe('Paid out');
  });

  it('is not entered by the decision date of a rejection', () => {
    const decisionOn = '2027-02-01';
    expect(pay({ decisionOn })[0]).toBe('payout');
    expect(pay({ decisionOn }, { rejection: rejection() })[0]).toBe('office');
  });

  it('is entered by the approval after a second application', () => {
    const second = {
      rejection: rejection(),
      route: 'direct' as const,
      postedOn: '2027-02-20',
    };
    expect(pay({ decisionOn: '2027-03-05' }, second).slice(0, 2)).toEqual([
      'payout',
      'Decision received',
    ]);
    // Still only the old decision on record.
    expect(pay({ decisionOn: '2027-02-02' }, second)[0]).toBe('office');
  });
});

describe('Closed', () => {
  const end = (over: Partial<ClaimFacts>) => placeClaim(facts(over));

  it('tells the endings apart', () => {
    expect(end({ ended: 'completed' }).closedAs).toBe('completed');
    expect(end({ ended: 'withdrawn' }).closedAs).toBe('withdrawn');
    expect(
      end({ ended: 'rejected', eligibility: 'closed_ineligible' }).closedAs
    ).toBe('ineligible');
    expect(end({ ended: 'rejected', rejection: rejection() })).toMatchObject({
      view: 'closed',
      closedAs: 'rejected',
      reason: 'Waiting period incomplete',
    });
    expect(
      end({ ended: 'rejected', stopReason: 'client_stopped' }).closedAs
    ).toBe('withdrawn');
    expect(end({ ended: 'rejected' }).closedAs).toBe('other');
  });

  it('keeps what is still going on in sight', () => {
    const open = (over: Partial<ClaimFacts>) =>
      end({ ended: 'rejected', ...over }).stillOpen;
    expect(open({})).toBeNull();
    expect(open({ rejection: rejection({ objection: 'submitted' }) })).toBe(
      'Objection submitted'
    );
    expect(
      open({
        rejection: rejection({
          objection: 'resolved',
          objectionDeadline: '2027-03-20',
        }),
      })
    ).toBeNull();
    expect(open({ submissionHold: 'withdrawal_received' })).toBe(
      'The withdrawal still has to be processed'
    );
    const objectionDeadline = '2027-03-20';
    expect(open({ rejection: rejection({ objectionDeadline }) })).toBe(
      'Objection possible until 20 March 2027'
    );
    expect(
      open({
        rejection: rejection({
          disposition: 'no_objection',
          objectionDeadline,
        }),
      })
    ).toBeNull();
    expect(open({ reapplied: true })).toBe('The client has a new claim');
    expect(
      open({
        ended: 'completed',
        money: money({ release: release({ transfer: 'not_received' }) }),
      })
    ).toBe('The client reports the payment as missing');
  });
});

describe('the other services', () => {
  it('bAV: preparation, law firm, provider, payment', () => {
    const bav = (over: Partial<ClaimFacts> = {}) =>
      at({ caseType: 'bav_cashout', identity: null, ...over });
    expect(bav()[0]).toBe('preparation');
    expect(bav({ releasedOn: '2027-03-01' })[0]).toBe('vividius');
    expect(bav(posted)).toEqual([
      'office',
      'Waiting for the provider',
      'office',
    ]);
    expect(bav({ ...posted, answered: true })[1]).toBe(
      'The provider has answered'
    );
    expect(bav({ ...posted, providerPaid: true })[0]).toBe('payout');
  });

  it('VBL: to be submitted, then with the fund', () => {
    const vbl = (over: Partial<ClaimFacts> = {}) =>
      at({
        caseType: 'vbl_refund',
        route: 'direct',
        reviewStatus: null,
        identity: null,
        ...over,
      });
    expect(vbl()).toEqual(['preparation', 'To be submitted', 'atlaes']);
    expect(vbl({ postedOn: '2027-03-01' })[1]).toBe(
      'Waiting for the pension fund'
    );
    expect(vbl({ sentUndated: true })).toEqual([
      'office',
      'Waiting for the pension fund',
      'office',
    ]);
  });

  it('an unfinished application is in none of the work views', () => {
    expect(at({ status: 'draft' })[0]).toBe('intake');
    expect(at({ status: 'draft', fileFrom: '2028-01-01' })[0]).toBe('intake');
  });
});
