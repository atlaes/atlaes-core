import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkWork,
  chooseCard,
  clientStage,
  findingProblem,
  CHECK_OUTCOMES,
  CHECK_SCHEMES,
  type EmployerFacts,
  type FindingFacts,
  type RefundFacts,
} from './service-checks';
import {
  cardText,
  employerEmail,
  findingDraft,
  CARD_COMMON,
  CHECK_TEXT_VERSION,
  EMPLOYER_EMAIL_SAMPLE,
  EMPLOYER_EMAIL_VERSION,
} from './service-check-texts';
import { newsIn } from '../services/client-updates/told';

const employer = (over: Partial<EmployerFacts> = {}): EmployerFacts => ({
  name: 'Example GmbH',
  kind: null,
  schemes: [],
  ...over,
});

describe('the card', () => {
  it('names an employer only on evidence of a company pension there', () => {
    expect(chooseCard([employer()])).toEqual({ variant: 'general' });
    expect(chooseCard([employer({ kind: 'private_company' })])).toEqual({
      variant: 'general',
    });
    expect(
      chooseCard([
        employer({ name: 'Other AG' }),
        employer({ schemes: ['company_pension'] }),
      ])
    ).toEqual({ variant: 'employer', employer: 'Example GmbH' });
    expect(chooseCard([])).toEqual({ variant: 'general' });
  });

  it('leads a public employer to the supplementary pension', () => {
    expect(chooseCard([employer({ kind: 'university_research' })])).toEqual({
      variant: 'supplementary',
      employer: 'Example GmbH',
      scheme: null,
    });
    expect(chooseCard([employer({ schemes: ['vbl'] })])).toMatchObject({
      variant: 'supplementary',
      scheme: 'vbl',
    });
    expect(chooseCard([employer({ schemes: ['other'] })])).toEqual({
      variant: 'general',
    });
  });

  it('uses the words of the handover for a supported employer', () => {
    expect(cardText({ variant: 'employer', employer: 'Siemens' })).toEqual({
      title: 'Could you have another pension from Siemens?',
      paragraphs: [
        "Siemens offers company pension benefits to some of its employees. You may have built up additional pension benefits during your time there, even if you weren't aware of it.",
        "Upload a German payslip from Siemens or a pension statement, and we'll check this for you free of charge.",
      ],
    });
    expect(CARD_COMMON.button).toBe('Check my documents');
    expect(CARD_COMMON.noPayslip).toBe("I don't have a payslip anymore");
  });
});

describe('what the client sees', () => {
  const open = { closed: false, reviewing: false };
  const waits: FindingFacts = { outcome: 'indication', needsDecision: true };
  const facts = (over: Partial<RefundFacts> = {}): RefundFacts => ({
    approved: false,
    told: false,
    rejected: false,
    ...over,
  });

  it('does not disclose a decision the client was not told about', () => {
    const before = clientStage(open, waits, facts());
    expect(before).toBe('waiting');
    expect(clientStage(open, waits, facts({ approved: true }))).toBe(before);
    expect(
      clientStage(open, waits, facts({ approved: true, told: true }))
    ).toBe('available');
    expect(clientStage(open, waits, facts({ rejected: true }))).toBe('on_hold');
  });

  it('shows independent findings at once, whatever the refund does', () => {
    const next: FindingFacts = { outcome: 'next_step', needsDecision: false };
    expect(clientStage(open, next, facts())).toBe('available');
    expect(
      clientStage(
        open,
        { outcome: 'inconclusive', needsDecision: false },
        facts()
      )
    ).toBe('inconclusive');
    expect(clientStage({ ...open, reviewing: true }, next, facts())).toBe(
      'in_review'
    );
  });

  it('brings staff back when the refund is approved, told or not', () => {
    const c = {
      ...open,
      decisionFollowedUp: false,
      nextStepWanted: false,
      nextActionOn: null,
    };
    expect(checkWork(c, waits, facts())).toBeNull();
    expect(checkWork(c, waits, facts({ approved: true }))).toBe('decision');
    expect(
      checkWork(
        { ...c, decisionFollowedUp: true },
        waits,
        facts({ approved: true })
      )
    ).toBeNull();
    expect(checkWork({ ...c, nextStepWanted: true }, waits, facts())).toBe(
      'client_wants'
    );
    expect(
      checkWork({ ...c, closed: true, reviewing: true }, null, facts())
    ).toBeNull();
  });
});

describe('a finding', () => {
  const f = {
    outcome: 'next_step' as const,
    needsDecision: false,
    scheme: 'vbl' as const,
    nextAction: 'Prepare the VBL claim',
    nextActionOn: '2027-01-08',
  };
  it('lets only a private company pension wait for the refund', () => {
    expect(findingProblem(f, '2027-01-05')).toBeNull();
    for (const scheme of ['vbl', 'zvk', 'vddb', 'vddko'] as const)
      expect(
        findingProblem({ ...f, scheme, needsDecision: true }, '2027-01-05')
      ).toMatch('Only a private company pension');
    expect(
      findingProblem(
        {
          ...f,
          scheme: 'company_pension',
          needsDecision: true,
          nextAction: null,
          nextActionOn: null,
        },
        '2027-01-05'
      )
    ).toBeNull();
  });
  it('needs the pension, and the next action with its day', () => {
    expect(findingProblem({ ...f, scheme: 'unknown' }, '2027-01-05')).toMatch(
      'which pension'
    );
    expect(findingProblem({ ...f, nextAction: null }, '2027-01-05')).toMatch(
      'together'
    );
    expect(findingProblem(f, '2027-01-09')).toMatch('past');
  });
  it('drafts never say anything about the refund', () => {
    for (const o of [
      'indication',
      'inconclusive',
      'more_information',
      'next_step',
    ] as const)
      for (const s of ['unknown', 'company_pension', 'vbl'] as const) {
        const d = findingDraft(o, s, 'Example GmbH');
        expect(newsIn(`${d.heading}. ${d.body}`)).toEqual([]);
      }
    expect(findingDraft('indication', 'company_pension', 'Siemens').body).toBe(
      'We found an indication of a company pension through your former employer, Siemens.'
    );
  });
  it('leaves unknown facts of the German e-mail blank', () => {
    const mail = employerEmail({ name: null, employer: null });
    expect(mail.body).toContain('Name: ____');
    expect(mail.body).not.toContain('null');
  });
});

describe('text versions', () => {
  const hash = (v: unknown) =>
    createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);

  it('an approval counts for exactly the e-mail that was approved', () => {
    expect(EMPLOYER_EMAIL_VERSION).toBe(
      `employer-email-${hash([
        EMPLOYER_EMAIL_SAMPLE,
        employerEmail({ name: null, employer: null }),
      ])}`
    );
  });

  // A result text was changed? Raise CHECK_TEXT_VERSION and add a line; the
  // lines that are here stay, findings on file name them.
  it('a change of a result text needs a new version', () => {
    const known: Record<string, string> = {
      '2026-12-31-draft-1': '258918f242eb',
    };
    const drafts = CHECK_OUTCOMES.flatMap((o) =>
      CHECK_SCHEMES.flatMap((s) => [
        findingDraft(o, s, null),
        findingDraft(o, s, 'Example GmbH'),
      ])
    );
    expect(hash(drafts)).toBe(known[CHECK_TEXT_VERSION]);
  });
});
