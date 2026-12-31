import { describe, expect, it } from 'vitest';
import { normalizeAccountCase } from '@/lib/account-api';
import type { PayoutTask } from '@/lib/payout-api';
import {
  HEADLINE_COPY,
  accountCaseTitle,
  clientTodo,
  endedView,
  headline,
  isClosed,
  isStopped,
  leftBehind,
  nothingToDo,
  payoutTodo,
  shownCase,
  shownRejection,
} from './home-state';

const task = (kind: PayoutTask['kind']): PayoutTask => ({
  kind,
  id: '1',
  title: 'Review your refund decision',
  dueDate: '2026-12-28',
  href: '/account/payout/review',
});
const payout = (...tasks: PayoutTask[]) => ({
  tasks,
  report: null,
  decision: null,
  decisionRequest: {
    open: false,
    uploadedAt: null,
    rejectedAt: null,
    notReceivedAt: null,
  },
});
const home = (fields: object) =>
  normalizeAccountCase({
    submissionDate: '2026-09-10',
    pensionOffice: 'DRV Bund',
    ...fields,
  });

describe('a rejection by the pension office', () => {
  const rejection = {
    status: 'reviewing',
    label: "We're reviewing the decision",
    heading: "We're reviewing the pension office's decision",
    paragraphs: ['One', 'Two'],
    promisedDate: '2027-02-01',
    documentUrl: null,
  };

  it('is shown once it was explained, also on a closed claim', () => {
    expect(home({}).rejection).toBeNull();
    expect(home({ rejection: { status: 'x' } }).rejection).toBeNull();
    expect(shownRejection(home({ rejection }), payout())).toEqual(rejection);
    expect(shownRejection(home({ rejection, closed: true }), payout())).toEqual(
      rejection
    );
  });

  it('does not hide a payout step or what the client ended', () => {
    const data = home({ rejection });
    expect(shownRejection(data, payout(task('review_decision')))).toBeNull();
    expect(
      shownRejection(home({ rejection, stopped: true }), payout())
    ).toBeNull();
  });
});

describe('overview headline', () => {
  it('a decision to review is not "submitted", and nobody waits for it', () => {
    const h = headline(
      home({ stage: 'payout' }),
      payout(task('review_decision'))
    );
    expect(h.title).toBe(HEADLINE_COPY.reviewDecision);
    expect(h.lead).toBe(
      'Your application was sent to DRV Bund on 10 September 2026.'
    );
  });

  it('decision and payout stages have their own headline', () => {
    for (const stage of ['decision', 'payout'] as const) {
      const h = headline(home({ stage }), payout());
      expect(h.title).toBe(HEADLINE_COPY[stage]);
      expect(h.lead).not.toMatch(/wait for their decision/);
    }
  });

  it('the earlier stages read as before', () => {
    const h = headline(home({ stage: 'submitted' }), undefined);
    expect(h.title).toBe('Your application has been submitted');
    expect(h.lead).toMatch(/wait for their decision/);
    expect(
      headline(
        home({ submissionDate: null, preparingNote: 'Checking.' }),
        payout()
      )
    ).toEqual({
      title: 'We are preparing your application',
      lead: 'Checking.',
    });
  });

  it('a stopped application is not being prepared and promises no update', () => {
    const h = headline(home({ stage: 'preparing', stopped: true }), payout());
    expect(h.title).toBe('Your application has been stopped');
    expect(h.lead).not.toMatch(/prepar|hear from us|update/i);
  });

  it('stopped, but invited to the payout all the same: the payout comes first', () => {
    const data = home({ stage: 'preparing', stopped: true });
    const invited = payout(task('release_refund'));
    expect(isStopped(data, undefined)).toBe(true);
    expect(isStopped(data, payout())).toBe(true);
    expect(isStopped(data, invited)).toBe(false);
    expect(headline(data, invited).title).toBe(HEADLINE_COPY.releaseRefund);
  });

  it('a closed application is not with the pension office, whatever its stage', () => {
    for (const stage of ['preparing', 'submitted', 'decision'] as const) {
      const h = headline(
        home({ stage, closed: true, closedByUs: true }),
        payout()
      );
      expect(h.title).toBe('We could not continue with your application');
      expect(h.lead).toMatch(/contact us/);
      expect(h.lead).not.toMatch(/pension office|wait|keep you informed/i);
    }
    const data = home({ stage: 'payout', closed: true });
    expect(isClosed(data, undefined)).toBe(true);
    expect(isClosed(data, payout(task('confirm_receipt')))).toBe(false);
  });

  it('closed, not known by whom: nobody is named', () => {
    const h = headline(home({ closed: true }), payout());
    expect(`${h.title}. ${h.lead}`).toBe(
      'This application is closed. If you have questions, contact us.'
    );
  });

  it('nothing about an ended application before the payout has answered', () => {
    const answer = (...tasks: PayoutTask[]) => ({
      data: payout(...tasks),
      failed: false,
    });
    for (const kind of ['closed', 'stopped'] as const) {
      const data = home({ [kind]: true });
      expect(endedView(data, { data: undefined, failed: false })).toBe(
        'loading'
      );
      expect(endedView(data, { data: undefined, failed: true })).toBe('error');
      expect(endedView(data, answer())).toBe(kind);
      expect(endedView(data, answer(task('confirm_receipt')))).toBeNull();
    }
    // An open application does not wait for it.
    expect(endedView(home({}), { data: undefined, failed: false })).toBeNull();
  });
});

describe('anything for you to do', () => {
  it('lists every open payout step with the button of its banner', () => {
    expect(payoutTodo(payout(task('review_decision')))).toEqual([
      {
        text: 'Review your refund decision',
        href: '/account/payout/review',
        label: 'Review my decision',
      },
    ]);
    expect(payoutTodo(payout(task('confirm_receipt')))).toHaveLength(1);
    expect(payoutTodo(payout())).toEqual([]);
  });
});

describe('identity step after the order', () => {
  it('is the first thing to do, with a link to the claim', () => {
    expect(clientTodo({ caseId: 'c1', identityStep: true }, undefined)).toEqual(
      [
        {
          text: 'Before your claim can be filed, your identity must be confirmed.',
          href: '/claims/c1',
          label: 'Confirm your identity',
        },
      ]
    );
    expect(clientTodo({ caseId: 'c1' }, undefined)).toEqual([]);
  });

  it('an order that waits says when we get in touch', () => {
    const text =
      "Everything is on track. We'll contact you on 15 February 2027.";
    const data = (identityPhase: string) =>
      normalizeAccountCase({ identityPhase, anythingToDo: { text } });
    expect(nothingToDo(data('waiting'), 'Nothing')).toBe(text);
    expect(nothingToDo(data('open'), 'Nothing')).toBe('Nothing');
    expect(clientTodo(data('waiting'), undefined)).toEqual([]);
  });
});

describe('an account with two refunds', () => {
  const [A, B] = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  ];
  const cases = [
    {
      claimId: A,
      name: 'Aiko Example',
      insuredName: null,
      receivedOn: '2026-12-20',
      amountEur: 4512.5,
      open: true,
    },
    {
      claimId: B,
      name: 'Aiko Example',
      insuredName: 'Kenji Example',
      receivedOn: '2026-11-02',
      amountEur: null,
      open: false,
    },
  ];

  it('offers the open ones, never the step of one by default', () => {
    const p = { ...payout(task('review_decision')), cases, choose: true };
    expect(payoutTodo(p)).toEqual([
      expect.objectContaining({
        href: `/account/payout?claim=${A}`,
        label: 'Open',
      }),
    ]);
    expect(payoutTodo(p)[0].text).toContain('Refund of Aiko Example');
    // Chosen: the steps of that refund, as with one.
    expect(payoutTodo({ ...p, choose: false })[0].href).toBe(
      '/account/payout/review'
    );
  });

  it('calls a payout additional as the server does', () => {
    const p = payout(task('review_decision'));
    expect(payoutTodo({ ...p, release: { additional: true } })[0].label).toBe(
      'Review additional refund'
    );
    expect(payoutTodo({ ...p, release: { additional: false } })[0].label).toBe(
      'Review my decision'
    );
  });
});

describe('an account with a payout customer’s case', () => {
  const cases = [
    { claimId: 'app', status: 'preparing' },
    { claimId: 'pay', status: 'payout', receivedOn: '2026-12-03' },
  ].map((c) => ({ name: 'Mei Example', receivedOn: null, asked: false, ...c }));
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

  it('names each case with its own state', () => {
    const [app, pay] = normalizeAccountCase({ claimId: 'pay', cases }).cases;
    expect(accountCaseTitle(app)).toBe(
      'Refund of Mei Example · We are preparing your application'
    );
    expect(accountCaseTitle(pay)).toContain('has reached the payout stage');
    expect(accountCaseTitle({ ...app, asked: true })).toContain('asked you');
  });

  it('links the steps of the case shown, and no ordinary account changes', () => {
    const payout = {
      tasks: [
        {
          kind: 'review_decision',
          id: 'd',
          title: 'Review your refund decision',
          dueDate: null,
          href: '/account/payout/review',
        },
      ],
      decision: null,
      decisionRequest: {},
    } as never;
    const data = { caseId: id(1), identityStep: false };
    expect(clientTodo(data, payout)[0].href).toBe('/account/payout/review');
    expect(clientTodo({ ...data, cases: cases as never }, payout)[0].href).toBe(
      `/account/payout/review?claim=${id(1)}`
    );
    expect(normalizeAccountCase({ claimId: 'app' }).cases).toEqual([]);
  });
});

describe('the case of the overview', () => {
  const [refund, company] = ['refund-case', 'company-case'];

  it('leaves the claim of a payout link opened before', () => {
    const data = home({ caseId: refund });
    expect(leftBehind(data, company)).toBe(true);
    // Until it is left, the links name the case shown.
    expect(shownCase(data, company)).toBe(refund);
  });

  it('names its case while the company pension has the payout', () => {
    const data = home({ caseId: refund, companyPayout: company });
    expect(data.companyPayout).toBe(company);
    expect(shownCase(data)).toBe(refund);
    expect(home({ caseId: refund }).companyPayout).toBeNull();
  });

  it('keeps its links as they are for the only claim', () => {
    const data = home({ caseId: refund });
    for (const looked of [null, refund]) {
      expect(leftBehind(data, looked)).toBe(false);
      expect(shownCase(data, looked)).toBeNull();
    }
  });

  it('keeps the choice between several refunds', () => {
    const data = { caseId: refund, cases: [{} as never, {} as never] };
    expect(leftBehind(data, company)).toBe(false);
    expect(shownCase(data, company)).toBe(refund);
  });
});
