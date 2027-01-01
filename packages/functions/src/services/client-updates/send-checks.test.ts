import { describe, expect, it } from 'vitest';
import {
  applicableTemplates,
  draftProblem,
  supportedScheduled,
  switchVariables,
  templateProblem,
  type ContactEvidence,
  type TemplateFacts,
} from './applicable-templates';
import {
  dispatchProblems,
  invalidLinks,
  saysWaiting,
  staleDates,
  type DispatchCheckInput,
} from './send-checks';
import { putReviewer } from './senior-review';
import { dueAfterDiscard } from './schedule';
import { renderTemplate } from './templates';
import { TEMPLATES } from './emails/templates';

const today = '2027-01-15';
const contact = (over: Partial<ContactEvidence>): ContactEvidence => ({
  id: 'k',
  type: 'status_enquiry',
  channel: 'phone',
  contactDate: '2027-01-10',
  uncertain: false,
  infoRequestSource: null,
  ...over,
});
const facts = (over: Partial<TemplateFacts> = {}): TemplateFacts => ({
  today,
  submissionDate: '2026-11-01',
  handedOver: true,
  decisionOnFile: false,
  decisionWaiting: false,
  contacts: [],
  review: null,
  sent: ['M0'],
  ...over,
});

/** Updates without news (R2_PROCESSING needs the office's name). */
const ANY_TIME = ['R1_ROUTINE', 'R3_WAIT'];

describe('which template fits the case', () => {
  it('a waiting case without contacts: only the scheduled texts', () => {
    expect(applicableTemplates(facts())).toEqual([
      'M1',
      'M2',
      'M3_ONWARD',
      ...ANY_TIME,
    ]);
  });

  it('after a call, a letter, a reminder: the text of that event', () => {
    const list = (k: Partial<ContactEvidence>) =>
      applicableTemplates(facts({ contacts: [contact(k)] }));
    expect(list({})).toContain('M3A');
    expect(list({})).not.toContain('M3B');
    expect(list({ channel: 'email' })).toContain('M3B');
    expect(list({ type: 'office_reply' })).toContain('M4');
    expect(list({ type: 'written_reminder' })).toContain('M5');
    expect(list({ type: 'transfer' })).toContain('E1');
    // Only a failed attempt, or an entry marked uncertain: nothing to tell.
    expect(list({ type: 'unsuccessful_attempt' })).not.toContain('M3A');
    expect(list({ uncertain: true })).not.toContain('M3A');
  });

  it('the enquiry text ends with the reply', () => {
    const contacts = [
      contact({ type: 'office_reply', contactDate: '2027-01-12' }),
      contact({ channel: 'email' }),
    ];
    expect(templateProblem('M3B', facts({ contacts }))).toContain('use M4');
  });

  it('information requests: by who answers', () => {
    const list = (infoRequestSource: string | null) =>
      applicableTemplates(
        facts({
          contacts: [contact({ type: 'info_request', infoRequestSource })],
        })
      ).filter((t) => /^(E2|OB)/.test(t));
    expect(list('customer')).toEqual(['E2A']);
    expect(list('file')).toEqual(['E2B']);
    expect(list('originals_oldenburg')).toEqual(['OB_ORIGINALS']);
  });

  it('age alone never supports a complaint; M6B needs the finished review', () => {
    const old = { submissionDate: '2026-06-01' };
    expect(templateProblem('M6A', facts(old))).toContain('no complaint');
    expect(templateProblem('M6B', facts(old))).toContain('not finished');
    expect(
      templateProblem(
        'M6B',
        facts({ ...old, review: { complaintFiled: false } })
      )
    ).toBeNull();
    expect(
      templateProblem(
        'M6B',
        facts({
          ...old,
          review: { complaintFiled: false },
          contacts: [contact({ type: 'complaint' })],
        })
      )
    ).toContain('use M6A');
    expect(applicableTemplates(facts(old))).toEqual(['M6_ONWARD', ...ANY_TIME]);
  });

  it('no "still waiting" text once a decision is on file', () => {
    const decided = facts({ decisionOnFile: true });
    expect(applicableTemplates(decided)).toEqual([]);
    // The draft that is there can still go out, once its text is corrected.
    for (const t of ['M1', 'M2', 'M3_ONWARD', 'M6B', 'M6_ONWARD'] as const)
      expect(draftProblem(t, decided)).toBeNull();
    expect(draftProblem('M6A', decided)).toContain('no complaint');
  });

  it('no "still waiting" text is offered while a decision waits for its check', () => {
    const waits = facts({
      decisionWaiting: true,
      contacts: [
        contact({}),
        contact({ type: 'written_reminder' }),
        contact({ type: 'complaint' }),
      ],
    });
    const offered = applicableTemplates(waits);
    expect(offered).toEqual(['M3A', 'M4']);
    for (const t of offered)
      expect(saysWaiting(TEMPLATES[t].paragraphs.join('\n')), t).toBe(false);
    expect(applicableTemplates({ ...waits, decisionWaiting: false })).toEqual(
      expect.arrayContaining(['M2', 'M5', 'M6A'])
    );
    expect(templateProblem('M1', waits)).toContain('waits to be checked');
    // The daily draft is written as before, and held when it is sent.
    expect(supportedScheduled('M1', waits)).toBe('M1');
    expect(draftProblem('M1', waits)).toBeNull();
  });

  it('M0 only until the first update after posting is due', () => {
    const on = (day: string, sent: string[] = []) =>
      templateProblem('M0', facts({ today: day, sent }));
    expect(on('2026-11-02')).toBeNull();
    expect(on('2026-11-26')).toBeNull();
    // 28 days end on a Sunday: due on the Berlin working day before it.
    expect(on('2026-11-27')).toContain('already due');
    expect(on('2026-11-02', ['M0'])).toContain('already sent');
    // One that was written late is not stuck.
    expect(draftProblem('M0', facts({ sent: [] }))).toBeNull();
    expect(draftProblem('M0', facts())).toContain('already sent');
  });

  it('an uncertain contact is named as such', () => {
    expect(
      templateProblem(
        'M3A',
        facts({ contacts: [contact({ uncertain: true })] })
      )
    ).toContain('uncertain');
  });

  it('the schedule avoids "they asked for nothing" when they did', () => {
    const asked = facts({ contacts: [contact({ type: 'info_request' })] });
    expect(supportedScheduled('M1', asked)).toBe('M3_ONWARD');
    expect(supportedScheduled('M1', facts())).toBe('M1');
  });
});

describe('values kept when the template changes', () => {
  it('keeps the promised date and takes the event from the log', () => {
    const v = switchVariables({
      from: 'M1',
      to: 'M3A',
      variables: { firstName: 'Ana', date: '29 January 2027' },
      evidence: { contactDate: '10 January 2027', date: '10 January 2027' },
      fallbackPromise: null,
    });
    expect(v).toMatchObject({
      firstName: 'Ana',
      customerUpdateDate: '29 January 2027',
      date: '10 January 2027',
    });
    // And back: the promise, not the day of the call.
    expect(
      switchVariables({
        from: 'M3A',
        to: 'M1',
        variables: v,
        evidence: null,
        fallbackPromise: null,
      }).date
    ).toBe('29 January 2027');
  });
});

const ACCOUNT = 'https://app.example.com/account';
const mail = (over: Partial<DispatchCheckInput> = {}) =>
  dispatchProblems({
    template: 'M1',
    templateTitle: 'First scheduled update',
    subject: 'Hello',
    body: `Hi Ana,\n\nI'll be back in touch by 29 January 2027.\n\nView your application: ${ACCOUNT}`,
    today,
    to: 'ana@example.com',
    clientName: { first: 'Ana Maria', last: 'Silva' },
    accountUrl: ACCOUNT,
    customerTaskOpen: false,
    decisionOnFile: false,
    decisionWaiting: false,
    templateProblem: null,
    otherDrafts: [],
    reviewer: { name: null, role: null },
    newerContacts: [],
    ...over,
  });

describe('checks before sending', () => {
  it('lets a correct update through', () => {
    expect(mail()).toEqual([]);
  });

  it('recipient: address valid and the one staff saw, greeting is theirs', () => {
    expect(mail({ to: 'ana' })[0]).toContain('not valid');
    expect(mail({ expectedTo: 'old@example.com' })[0]).toContain('has changed');
    expect(mail({ expectedTo: 'ANA@example.com' })).toEqual([]);
    expect(mail({ body: 'Hi Tom,\n\nNews.' })[0]).toContain('greets "Tom"');
    expect(mail({ body: 'Dear Ms Silva,\n\nNews.' })).toEqual([]);
  });

  it('stale dates: announced ones only, not history', () => {
    expect(staleDates("I'll update you by 14 January 2027.", today)).toEqual([
      '14 January 2027',
    ]);
    expect(
      staleDates('Our next follow-up is scheduled for 2 January 2027.', today)
    ).toEqual(['2 January 2027']);
    expect(staleDates("I'll update you by 15 January 2027.", today)).toEqual(
      []
    );
    expect(
      staleDates(
        'We spoke to the office on 3 January 2027. It had to answer by 4 January 2027.',
        today
      )
    ).toEqual([]);
    expect(mail({ promisedUpdateDate: '2027-01-01' })[0]).toContain(
      'has passed'
    );
  });

  it('links: complete https addresses, and the right account', () => {
    expect(
      invalidLinks('See http://a.example, https:// and www.x.de.', ACCOUNT)
    ).toEqual(['http://a.example', 'https://', 'www.x.de']);
    expect(invalidLinks(`Go to ${ACCOUNT}.`, ACCOUNT)).toEqual([]);
    expect(
      mail({ body: 'Hi Ana,\n\nhttps://old.example.com/account' })[0]
    ).toContain('not the current one');
  });

  it('another draft, a newer contact, an unsupported template', () => {
    expect(mail({ otherDrafts: [{ templateKey: 'M4' }] })[0]).toContain('M4');
    // E3 is an acknowledgement and goes out beside the scheduled update.
    expect(mail({ otherDrafts: [{ templateKey: 'E3' }] })).toEqual([]);
    expect(
      mail({ template: 'E3', otherDrafts: [{ templateKey: 'M1' }] })
    ).toEqual([]);
    expect(
      mail({ newerContacts: [{ contactDate: '2027-01-14' }] })[0]
    ).toContain('2027-01-14');
    expect(mail({ templateProblem: 'no reply is logged' })[0]).toContain(
      'does not fit'
    );
  });

  it('nothing to do while the client owes something; waiting after a decision', () => {
    const body = 'Hi Ana,\n\nThere’s nothing you need to do for this step.';
    expect(mail({ body, customerTaskOpen: true })[0]).toContain(
      'nothing to do'
    );
    expect(mail({ body })).toEqual([]);
    expect(
      mail({
        body: "Hi Ana,\n\nWe're still waiting for the office's decision.",
        decisionOnFile: true,
      })[0]
    ).toContain('one is on file');
  });

  it('with a decision on file: every default text is stopped, a true one is not', () => {
    for (const template of [
      'M1',
      'M2',
      'M3_ONWARD',
      'M6B',
      'M6_ONWARD',
    ] as const) {
      const { body } = renderTemplate({
        template,
        variables: { firstName: 'Ana', pensionOffice: 'DRV Bund (Ref. 12)' },
        accountUrl: ACCOUNT,
        customerTaskOpen: false,
      });
      const of = (over: object) => mail({ template, body, ...over }).join();
      expect(of({ decisionOnFile: true }), template).toContain(
        'one is on file'
      );
      expect(of({}), template).not.toContain('one is on file');
    }
    for (const text of [
      "We've received the official decision and are now waiting for the funds to arrive.",
      "We're still waiting for the payment that follows the decision.",
      "We're still waiting for your refund to arrive after the decision.",
    ])
      expect(
        mail({ body: `Hi Ana,\n\n${text}`, decisionOnFile: true })
      ).toEqual([]);
  });

  it('a decision nobody checked holds routine updates and "still waiting"', () => {
    const waits = { decisionWaiting: true };
    expect(mail(waits)[0]).toContain('has not been checked yet');
    expect(mail({ ...waits, template: 'E1' })).toEqual([]);
    expect(
      mail({
        ...waits,
        template: 'M4',
        body: "Hi Ana,\n\nWe're still waiting for the decision.",
      })[0]
    ).toContain('has not been checked yet');
  });

  it('a recorded rejection is no refund decision to verify or publish', () => {
    const [problem] = mail({ decisionWaiting: true, officeRejected: true });
    expect(problem).toContain('DRV rejection');
    expect(problem).not.toContain('publish');
    expect(
      templateProblem(
        'M1',
        facts({ decisionWaiting: true, officeRejected: true })
      )
    ).toContain('the pension office rejected the application');
  });

  it('M5 and M6B name the reviewer of the case', () => {
    expect(mail({ template: 'M6B' })[0]).toContain('Choose the reviewer');
    const reviewer = { name: 'Rita Example', role: 'managing director' };
    expect(mail({ template: 'M6B', reviewer })[0]).toContain('Rita Example');
  });
});

it('a discarded update stays away for one interval, also when long overdue', () => {
  const posted = '2026-11-01';
  expect(dueAfterDiscard(posted, '2026-12-28', '2026-12-25')).toBe(
    '2027-01-25'
  );
  expect(dueAfterDiscard(posted, '2026-12-28', '2027-02-10')).toBe(
    '2027-03-10'
  );
  // Fortnightly from six months.
  expect(dueAfterDiscard(posted, '2027-05-10', '2027-05-10')).toBe(
    '2027-05-24'
  );
});

it('a new reviewer replaces the slot or the person before, nothing else', () => {
  const next = { name: 'Rita Example', role: 'managing director' as const };
  expect(
    putReviewer(
      'so [reviewer name], our [head of customer service / managing director], has',
      next,
      { name: null, role: null }
    )
  ).toBe('so Rita Example, our managing director, has');
  expect(
    putReviewer(
      '[reviewer name], our [senior case manager / managing director], has',
      next,
      { name: null, role: null }
    )
  ).toBe('Rita Example, our managing director, has');
  // Saved before the role was renamed.
  expect(
    putReviewer('Sam Sample, our head of customer service, has', next, {
      name: 'Sam Sample',
      role: 'head of customer service',
    })
  ).toBe('Rita Example, our managing director, has');
  expect(
    putReviewer('Sam Sample, our managing director, and Sam Sample', next, {
      name: 'Sam Sample',
      role: 'managing director',
    })
  ).toBe('Rita Example, our managing director, and Sam Sample');
});
