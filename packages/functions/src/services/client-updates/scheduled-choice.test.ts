/** Which text the next update gets, and what makes a draft outdated. */
import { describe, expect, it } from 'vitest';
import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import {
  applicableTemplates,
  templateProblem,
  type TemplateFacts,
} from './applicable-templates';
import { shownOfficeAction } from './case-columns';
import { TEMPLATES } from './emails/templates';
import {
  INTERIM_TEXTS,
  PAST_SIX_MONTHS,
  ROTATION,
  UPDATE_TEXTS,
} from './emails/update-texts';
import { interimKind } from './interim';
import { promiseOfText, promisedDates } from './promise';
import {
  actionAhead,
  chooseScheduled,
  intervalLimit,
  outdatedReason,
  updatePrompts,
} from './scheduled-choice';
import { dueAfterDiscard, latestNextUpdate } from './schedule';
import { dispatchProblems, saysWaiting } from './send-checks';
import { checkBeforeSend, renderTemplate } from './templates';

const facts = (over: Partial<TemplateFacts> = {}): TemplateFacts => ({
  today: '2027-01-08',
  submissionDate: '2026-09-15',
  handedOver: true,
  decisionOnFile: false,
  decisionWaiting: false,
  contacts: [],
  review: null,
  sent: ['M2', 'M1', 'M0'],
  interim: null,
  officeKnown: true,
  ...over,
});
const choose = (over: Partial<TemplateFacts> = {}, sent = 2, said = false) =>
  chooseScheduled(facts(over), { scheduledSent: sent, said });
const late = { submissionDate: '2026-06-01' };
const mail = (
  template: ClientUpdateTemplate,
  vars: Record<string, string | null> = {},
  customerTaskOpen = false
) =>
  renderTemplate({
    template,
    variables: {
      firstName: 'Ana',
      pensionOffice: 'DRV Test',
      customerUpdateDate: '5 February 2027',
      actionDate: '20 January 2027',
      specificNextAction: 'call the pension office',
      caseManagerSignature: 'Your Case Management Team',
      ...vars,
    },
    accountUrl: 'https://example.com/account',
    customerTaskOpen,
  });

describe('the rotation', () => {
  it('starts with the third update and follows what was sent last', () => {
    expect(choose({}, 0)).toBe('M1');
    expect(choose({}, 1)).toBe('M2');
    expect(choose()).toBe('R1_ROUTINE');
    expect(choose({ sent: ['R1_ROUTINE', 'M2'] }, 3)).toBe('R2_PROCESSING');
    expect(choose({ sent: ['R2_PROCESSING', 'R1_ROUTINE'] }, 4)).toBe(
      'R3_WAIT'
    );
    expect(choose({ sent: ['R3_WAIT', 'R2_PROCESSING'] }, 5)).toBe(
      'R1_ROUTINE'
    );
    // Another text in between does not start it again.
    expect(choose({ sent: ['M4', 'R2_PROCESSING'] }, 5)).toBe('R3_WAIT');
  });

  it('also runs after six months', () => {
    expect(choose(late, 0)).toBe('R1_ROUTINE');
    expect(choose({ ...late, news: true }, 4)).toBe('M6_ONWARD');
  });

  it('leaves out "no correspondence" when it is not true', () => {
    const sent = ['R1_ROUTINE'];
    expect(choose({ sent, heard: true }, 3)).toBe('R3_WAIT');
    expect(choose({ sent, officeKnown: false }, 3)).toBe('R3_WAIT');
  });

  it('gives way to real developments', () => {
    expect(choose({ news: true })).toBe('M3_ONWARD');
    expect(choose({}, 2, true)).toBe('M3_ONWARD');
    expect(choose({ missedCall: true })).toBe('CALL_MISSED');
    expect(choose({ missedCall: true }, 0)).toBe('CALL_MISSED');
    expect(choose({ missedCall: true }, 2, true)).toBe('M3_ONWARD');
  });
});

describe('one item without the other', () => {
  it('names the missing one, and announces it once', () => {
    expect(choose({ interim: 'funds', missedCall: true }, 0)).toBe('F1_FUNDS');
    expect(choose({ interim: 'funds', sent: ['F1_FUNDS'] })).toBe(
      'F1_FUNDS_NEXT'
    );
    expect(choose({ interim: 'decision', decisionOnFile: true })).toBe(
      'F2_DECISION'
    );
    expect(
      choose({
        interim: 'decision',
        decisionOnFile: true,
        sent: ['F2_DECISION_NEXT', 'F2_DECISION'],
      })
    ).toBe('F2_DECISION_NEXT');
    expect(choose({ interim: 'unclear' })).toBeNull();
    expect(choose({ decisionOnFile: true })).toBeNull();
  });

  it('offers staff the matching text only', () => {
    expect(applicableTemplates(facts({ interim: 'funds' }))).toEqual([
      'F1_FUNDS',
    ]);
    expect(
      applicableTemplates(
        facts({
          interim: 'decision',
          decisionOnFile: true,
          sent: ['F2_DECISION'],
        })
      )
    ).toEqual(['F2_DECISION_NEXT']);
    expect(applicableTemplates(facts({ interim: 'unclear' }))).toEqual([]);
    // An upload nobody checked: nothing about a missing decision.
    expect(
      templateProblem(
        'F1_FUNDS',
        facts({ interim: 'funds', decisionWaiting: true })
      )
    ).toContain('waits to be checked');
  });

  it('comes from the list of outstanding documents', () => {
    const kind = (items: [string, string | null][], over = {}) =>
      interimKind({
        items: items.map(([k, releaseId]) => ({ kind: k, releaseId })),
        settledOrStopped: false,
        paidElsewhere: false,
        noted: items.length > 0,
        ...over,
      });
    expect(kind([])).toBeNull();
    expect(kind([['decision', 'r1']])).toBe('funds');
    expect(kind([['payment', null]])).toBe('decision');
    expect(kind([['reconcile', 'r1']])).toBe('unclear');
    // Noted by hand, never booked; or nothing outstanding any more.
    expect(kind([['decision', null]])).toBe('unclear');
    expect(kind([], { noted: true })).toBe('unclear');
    expect(kind([['decision', 'r2']], { settledOrStopped: true })).toBe(
      'unclear'
    );
    expect(kind([], { paidElsewhere: true })).toBe('unclear');
  });

  it('sent on 8 January, the next one is due by 15 January', () => {
    const f = { interim: 'funds' as const, sent: [] };
    expect(intervalLimit(f)).toBe(7);
    expect(latestNextUpdate('2026-09-15', '2027-01-08', intervalLimit(f))).toBe(
      '2027-01-15'
    );
    expect(dueAfterDiscard('2026-09-15', '2027-01-08', '2027-01-08', 7)).toBe(
      '2027-01-15'
    );
    const promise = (day: string, iso: string, limit: number | null) =>
      promiseOfText({
        body: `Hi Ana,\n\nWe'll be in touch by ${day} at the latest.`,
        promisedUpdateDate: iso,
        current: '2027-01-08',
        today: '2027-01-08',
        submissionDate: '2026-09-15',
        active: true,
        limit,
      });
    expect(promise('15 January 2027', '2027-01-15', 7).problem).toBeNull();
    expect(promise('18 January 2027', '2027-01-18', 7).problem).toContain(
      'more than 7 days'
    );
    expect(promise('18 January 2027', '2027-01-18', null).problem).toBeNull();
    // The limit outlives an item that turned out unclear, once told.
    expect(intervalLimit({ interim: 'unclear', sent: ['F1_FUNDS'] })).toBe(7);
    expect(intervalLimit({ interim: 'unclear', sent: [] })).toBeNull();
    expect(intervalLimit({ interim: null, sent: ['F1_FUNDS'] })).toBeNull();
  });

  it('after the text about a complaint two weeks, and still 7 days while one item is missing', () => {
    const sent = ['M6A'];
    expect(intervalLimit({ interim: null, sent })).toBe(14);
    expect(intervalLimit({ interim: 'unclear', sent })).toBe(14);
    expect(intervalLimit({ interim: 'funds', sent })).toBe(7);
    expect(intervalLimit({ interim: 'decision', sent })).toBe(7);
    expect(intervalLimit({ interim: null, sent: ['M3_ONWARD'] })).toBeNull();
  });
});

describe('the texts', () => {
  it('are the ones of the handover', () => {
    expect(mail('CALL_MISSED')).toMatchObject({
      subject: 'Your refund application — checking in as promised',
      body: "Hi Ana,\n\nJust a quick update, as promised. We're still waiting for the pension office's decision.\n\nWe've tried to reach them by phone and will continue following up. There's nothing you need to do at this stage.\n\nWe'll be in touch as soon as we have news, or by 5 February 2027 at the latest.\n\nBest regards,\nYour Case Management Team",
    });
    expect(mail('R1_ROUTINE')).toMatchObject({
      subject: 'A quick update on your pension refund',
      body: "Hi Ana,\n\nJust checking in as promised. We're still waiting for the pension office's decision on your refund application.\n\nOur next follow-up is scheduled for 20 January 2027. There's nothing you need to do at the moment.\n\nWe'll keep you informed as soon as there's any news. In any case, you'll hear from us again by 5 February 2027.\n\nBest regards,\nYour Case Management Team",
    });
    expect(mail('R2_PROCESSING')).toMatchObject({
      subject: 'Your pension refund — latest update',
      body: "Hi Ana,\n\nWe wanted to let you know that your refund application is still pending with DRV Test.\n\nSince our last update, we haven't received any further correspondence. We're keeping track of your application and will follow up again on 20 January 2027.\n\nWe'll be back in touch by 5 February 2027, or sooner if anything changes.\n\nBest regards,\nYour Case Management Team",
    });
    expect(mail('R3_WAIT')).toMatchObject({
      subject: 'Checking in on your refund application',
      body: "Hi Ana,\n\nWe appreciate that waiting for your refund can be frustrating, especially when there hasn't been much news to share.\n\nWe're continuing to monitor your application and have our next follow-up scheduled for 20 January 2027.\n\nYou can leave this with us. We'll keep you informed and get back to you by 5 February 2027 at the latest.\n\nBest regards,\nYour Case Management Team",
    });
    expect(mail('F1_FUNDS').body).toBe(
      "Hi Ana,\n\nGood news! The pension office has transferred your refund to our partner law firm.\n\nWe're now waiting for the official written decision from the pension office. Once we've received and checked it, we'll invite you to review your refund and arrange your payout.\n\nThere's nothing you need to do at this stage. We'll be in touch as soon as everything is ready, or by 5 February 2027 at the latest.\n\nBest regards,\nYour Case Management Team"
    );
    expect(mail('F2_DECISION').body).toBe(
      "Hi Ana,\n\nGood news! The pension office has approved your refund.\n\nWe've received the official decision and are now waiting for the funds to arrive in our partner law firm's escrow account.\n\nAs soon as everything is ready, we'll invite you to review your refund and arrange your payout.\n\nWe'll be in touch by 5 February 2027 at the latest.\n\nBest regards,\nYour Case Management Team"
    );
  });

  it('name no follow-up when none is ahead', () => {
    for (const t of ROTATION) {
      const { body, unresolved } = mail(t, { actionDate: null });
      expect(body, t).not.toMatch(/follow[- ]up|\[|\n\n\n/);
      expect(unresolved, t).toEqual([]);
    }
  });

  it('do not say "nothing to do" while the client owes something', () => {
    for (const t of UPDATE_TEXTS) {
      const { body } = mail(t, { interimProgress: 'x' }, true);
      expect(body, t).not.toMatch(/nothing you need|leave this with us/);
      expect(
        checkBeforeSend({ subject: '', body, customerTaskOpen: true }).ok,
        t
      ).toBe(true);
    }
  });

  it('from six months name the next action, or cannot go out', () => {
    for (const t of ['CALL_MISSED', ...ROTATION] as const) {
      const six = { [PAST_SIX_MONTHS]: 'true' };
      expect(mail(t, six).body, t).toContain(
        "We'll call the pension office by 20 January 2027."
      );
      const none = mail(t, { ...six, actionDate: null });
      expect(none.unresolved, t).toContain('actionDate');
      expect(
        checkBeforeSend({
          subject: '',
          body: none.body,
          customerTaskOpen: false,
        }).ok
      ).toBe(false);
    }
  });

  it('a further interim update waits for what staff did about it', () => {
    for (const t of ['F1_FUNDS_NEXT', 'F2_DECISION_NEXT'] as const) {
      const { body, unresolved } = mail(t);
      expect(unresolved).toEqual(['interimProgress']);
      expect(body).not.toContain('Good news');
    }
  });

  it('promise one date only, and say what is missing', () => {
    for (const t of UPDATE_TEXTS)
      for (const late of [null, 'true'])
        expect(
          promisedDates(
            mail(t, { interimProgress: 'x', [PAST_SIX_MONTHS]: late }).body
          ),
          t
        ).toEqual(['2027-02-05']);
    const says = (t: ClientUpdateTemplate) =>
      saysWaiting(TEMPLATES[t].paragraphs.join('\n'));
    expect(INTERIM_TEXTS.map(says)).toEqual([true, true, false, false]);
  });
});

describe('an open draft', () => {
  const why = (
    templateKey: string,
    body: string,
    over: Partial<TemplateFacts>,
    action: { date: string } | null = null,
    statedAction?: string
  ) =>
    outdatedReason({ templateKey, body, statedAction }, facts(over), action)
      ?.key ?? null;
  const waits = "We're still waiting for the decision.";

  it('is outdated once the decision or the money is there', () => {
    expect(why('M3_ONWARD', waits, {})).toBeNull();
    expect(why('M3_ONWARD', waits, { interim: 'funds' })).toBe('funds');
    expect(why('M4', waits, { interim: 'decision' })).toBe('decision');
    expect(why('F1_FUNDS', waits, { interim: 'funds' })).toBeNull();
    expect(why('F1_FUNDS', waits, { interim: 'unclear' })).toBe('unclear');
    expect(why('F2_DECISION', 'x', {})).toBe('gone');
    // News of its own stays.
    expect(why('E1', 'Your case moved.', { interim: 'funds' })).toBeNull();
  });

  it('is outdated after a newer call, letter or date', () => {
    expect(why('CALL_MISSED', waits, { missedCall: true })).toBeNull();
    expect(why('CALL_MISSED', waits, {})).toBe('call');
    expect(
      why('R2_PROCESSING', "We haven't received any further correspondence.", {
        heard: true,
      })
    ).toBe('heard');
    const said = 'Our next follow-up is scheduled for 20 January 2027.';
    const day = '20 January 2027';
    expect(why('R1_ROUTINE', said, {}, { date: '2027-01-20' }, day)).toBeNull();
    expect(why('R1_ROUTINE', said, {}, null, day)).toContain('none');
    expect(why('R1_ROUTINE', 'No date.', {}, null, day)).toBeNull();
  });

  it('cannot say what is no longer true', () => {
    const problems = (body: string, over: object) =>
      dispatchProblems({
        template: 'M4',
        templateTitle: 'x',
        templateProblem: null,
        subject: 'x',
        body: `Hi Ana,\n\n${body}`,
        today: '2027-01-08',
        to: 'ana@example.com',
        clientName: { first: 'Ana', last: null },
        accountUrl: 'https://example.com/account',
        customerTaskOpen: false,
        decisionOnFile: false,
        decisionWaiting: false,
        otherDrafts: [],
        reviewer: { name: null, role: null },
        newerContacts: [],
        ...over,
      }).join();
    const money = "We're now waiting for the funds to arrive.";
    expect(problems(money, {})).toBe('');
    expect(problems(money, { fundsOnFile: true })).toContain('on file');
    const none = "We haven't received any further correspondence.";
    expect(problems(none, {})).toBe('');
    expect(problems(none, { heardSinceLast: true })).toContain('one did');
  });
});

describe('the next step with the office', () => {
  const action = (dueDate: string, over: object = {}) =>
    ({
      id: 'a',
      type: 'follow_up',
      label: 'Call the office again',
      dueDate,
      owner: 'Team',
      status: 'open',
      ...over,
    }) as Parameters<typeof actionAhead>[0] & object;

  it('is only one that is still ahead', () => {
    expect(actionAhead(action('2027-01-20'), '2027-01-08')).toEqual({
      date: '2027-01-20',
      what: 'call the office again',
    });
    expect(actionAhead(action('2027-01-07'), '2027-01-08')).toBeNull();
    expect(
      actionAhead(action('2027-01-20', { status: 'done' }), '2027-01-08')
    ).toBeNull();
    // Overdue, but a call is planned beside it.
    expect(
      actionAhead(
        action('2027-01-07', { plannedCall: action('2027-01-12') }),
        '2027-01-08'
      )?.date
    ).toBe('2027-01-12');
    expect(
      actionAhead(action('2027-01-20', { type: 'senior_review' }), '2027-01-08')
        ?.what
    ).toContain('review your application');
  });

  it('staff are asked in time to plan one, or to write themselves', () => {
    const ask = (over: object) =>
      updatePrompts({
        submissionDate: '2026-06-01',
        due: '2027-01-22',
        interim: null,
        action: null,
        today: '2027-01-15',
        ...over,
      });
    expect(ask({})).toEqual({ planAction: '2027-01-15', noText: null });
    expect(ask({ today: '2027-01-14' }).planAction).toBeNull();
    expect(ask({ action: { date: '2027-01-20' } }).planAction).toBeNull();
    expect(ask({ submissionDate: '2026-11-01' }).planAction).toBeNull();
    expect(ask({ interim: 'funds' }).planAction).toBeNull();
    expect(ask({ interim: 'unclear' }).noText).toBeNull();
    expect(ask({ interim: 'unclear', today: '2027-01-21' }).noText).toBe(
      '2027-01-22'
    );
  });
});

describe('the question whether the office has decided', () => {
  const shown = (type: string, label: string, over: object) =>
    shownOfficeAction(
      {
        status: 'processing',
        caseType: 'drv_refund',
        pensionType: null,
        clientUpdateStopReason: null,
        ...over,
      } as unknown as Parameters<typeof shownOfficeAction>[0],
      { type, label } as Parameters<typeof shownOfficeAction>[1]
    );
  const routine = [
    'status_enquiry',
    'Contact the pension office to check where the application stands',
  ] as const;

  it('ends with the decision or the money; what staff planned stays', () => {
    expect(shown(...routine, {})).not.toBeNull();
    expect(shown(...routine, { decisionReceivedAt: new Date() })).toBeNull();
    expect(shown(...routine, { fundsReceivedAt: new Date() })).toBeNull();
    const money = { fundsReceivedAt: new Date() };
    expect(shown('follow_up', 'Ask for the letter', money)).not.toBeNull();
    expect(shown('confirm_receipt_new_office', 'x', money)).not.toBeNull();
  });
});
