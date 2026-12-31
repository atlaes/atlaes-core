import { describe, expect, it } from 'vitest';
import {
  askAgainBody,
  attachedText,
  CHECK_LABELS,
  DECISION_CHECK_LABELS,
  emptyLine,
  eventLine,
  evidenceLine,
  hasPlace,
  isTranslated,
  pagesFrom,
  recordBody,
  shownDate,
  stageOf,
} from '../../../../apps/admin/lib/clarification-rules';
import type {
  Clarification,
  ClarificationInterval,
} from '../../../../apps/admin/lib/clarifications-api';
import {
  DECISION_CHECKS,
  NEEDS_INSTITUTION,
  REVIEW_CHECKS,
} from '../services/clarifications/rules';
import { attachedDe } from '../services/clarifications/texts';

const interval = (v: Partial<ClarificationInterval>) =>
  ({ evidence: [], noEvidence: false, ...v }) as ClarificationInterval;

describe('Kontenklärung card', () => {
  it('asks staff to confirm what the server wants confirmed', () => {
    expect(CHECK_LABELS).toEqual(REVIEW_CHECKS);
    expect(DECISION_CHECK_LABELS).toEqual(DECISION_CHECKS);
  });

  it('asks for an employer or school exactly where the server does', () => {
    for (const kind of ['employment', 'school', 'university', 'unemployment'])
      expect(hasPlace(kind)).toBe(
        (NEEDS_INSTITUTION as readonly string[]).includes(kind)
      );
  });

  it('shows a date as exact as it is', () => {
    expect(['2015', '2015-03', '2015-03-04'].map(shownDate)).toEqual([
      '2015',
      '03/2015',
      '04.03.2015',
    ]);
  });

  it('tells a missing document from the statement that there is none', () => {
    expect(evidenceLine(interval({}))).toContain('did not say');
    expect(evidenceLine(interval({ noEvidence: true }))).toBe(
      'The client says that there are no documents for this period'
    );
  });

  it('does not take English words in brackets for German', () => {
    expect(isTranslated('Studium [ÜBERSETZEN: abroad]')).toBe(false);
    expect(isTranslated('Studium im Ausland')).toBe(true);
    expect(isTranslated('  ')).toBe(false);
  });

  it('reads pages as people write them', () => {
    expect(pagesFrom('2, 4-6')).toEqual([2, 4, 5, 6]);
    for (const wrong of ['', '0', '6-4', 'two'])
      expect(pagesFrom(wrong)).toBe(null);
  });

  it('sends the lines that are filled in, and none that is half', () => {
    const line = { ...emptyLine(), from: '2015-01-01', to: '2015-12-31' };
    expect(
      recordBody('gaps', false, [emptyLine()], [{ ...line, page: '3' }])
    ).toEqual({
      scope: 'gaps',
      useA0111: false,
      periods: [],
      intervals: [
        {
          from: '2015-01-01',
          to: '2015-12-31',
          page: 3,
          question: null,
          evidenceRequest: null,
        },
      ],
    });
    expect(recordBody('gaps', false, [{ ...line, to: '' }], [])).toBe(null);
  });

  it('names the step the Kontenklärung is at', () => {
    const c = (v: object) =>
      stageOf({
        state: 'response_received',
        periods: [],
        intervals: [{ status: 'accepted' }],
        responses: [],
        form: { used: false },
        endReason: null,
        ...v,
      } as unknown as Clarification);
    expect(c({ state: 'internal_review' }).label).toBe(
      'Awaiting internal review'
    );
    expect(c({ state: 'with_customer' }).label).toBe(
      'Awaiting customer information'
    );
    expect(c({ intervals: [{ status: 'answered' }] })).toMatchObject({
      label: 'Customer response received',
      next: 'Check every answer and its German text.',
    });
    expect(c({ form: { used: true, signedVersion: null } }).next).toContain(
      'authorised'
    );
    expect(c({ responses: [{ ready: true }] }).next).toContain('by hand');
    expect(
      c({ responses: [{ ready: false, forwardedOn: '2027-01-01' }] }).label
    ).toBe('Sent to the pension office');
  });

  it('sends a new office deadline with "Ask again", never the old one', () => {
    const c = {
      periods: [{ id: 'p' }],
      intervals: [{ id: 'i' }],
      officeDeadline: '2027-02-01',
    } as unknown as Clarification;
    const v = {
      reasons: { i: ' The degree ', p: ' ' },
      only: { i: true },
      questions: '',
      sign: false,
      dueDate: '2027-02-20',
      officeDeadline: '2027-03-01',
      mail: null,
    };
    expect(askAgainBody(c, v)).toEqual({
      items: [{ id: 'i', reason: 'The degree', evidenceOnly: true }],
      questionsReason: null,
      sign: false,
      dueDate: '2027-02-20',
      officeDeadline: '2027-03-01',
      mail: null,
    });
    for (const officeDeadline of ['2027-02-01', ''])
      expect(askAgainBody(c, { ...v, officeDeadline }).officeDeadline).toBe(
        null
      );
  });

  it('shows the sentence about documents as the server writes it', () => {
    for (const names of [[], ['a.pdf'], ['a.pdf', 'b  c.pdf']])
      expect(attachedText(names)).toBe(attachedDe(names));
  });

  it('says who gave an answer, and how', () => {
    const e = {
      id: '1',
      action: 'interval_answered',
      byClient: false,
      by: 'Test Staff',
      text: null,
      via: 'phone',
      at: '',
    };
    expect(eventLine(e)).toBe(
      'Answer about a period, told on the phone · Test Staff'
    );
    expect(eventLine({ ...e, byClient: true, via: null })).toBe(
      'Answer about a period · client'
    );
  });
});
