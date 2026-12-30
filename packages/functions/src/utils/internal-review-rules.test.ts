/** The internal review forms' rules; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  PASSAGE_MAX,
  askInput,
  chosenReviewer,
  decisionInput,
  reviewState,
  selectedPassage,
} from '../../../../apps/admin/lib/internal-review-rules';

describe('the marked passage', () => {
  const inside = {} as Node;
  const outside = {} as Node;
  const box = { contains: (n: Node | null) => n === inside };
  const marked = (from: Node, to: Node, text: string) => ({
    anchorNode: from,
    focusNode: to,
    toString: () => text,
  });

  it('is what was marked in the letter text, without outer spaces', () => {
    expect(
      selectedPassage(marked(inside, inside, '\n Zeile 1\nZeile 2 '), box)
    ).toBe('Zeile 1\nZeile 2');
    expect(
      selectedPassage(marked(inside, inside, 'x'.repeat(20000)), box)
    ).toHaveLength(PASSAGE_MAX);
  });

  it('is empty when the marking is or ends elsewhere', () => {
    expect(selectedPassage(marked(outside, outside, 'x'), box)).toBe('');
    expect(selectedPassage(marked(inside, outside, 'x'), box)).toBe('');
    expect(selectedPassage(marked(inside, inside, '  '), box)).toBe('');
    expect(selectedPassage(null, box)).toBe('');
    expect(selectedPassage(marked(inside, inside, 'x'), null)).toBe('');
  });
});

describe('forms', () => {
  it('preselects the reviewer from Settings until another is chosen', () => {
    expect(chosenReviewer({ reviewerId: null }, 'a')).toBe('a');
    expect(chosenReviewer({ reviewerId: 'b' }, 'a')).toBe('b');
    // Emptied by hand: stays empty, so the form asks for a choice.
    expect(chosenReviewer({ reviewerId: '' }, 'a')).toBe('');
    expect(chosenReviewer({ reviewerId: null }, null)).toBe('');
  });

  it('sends trimmed texts and null for empty ones', () => {
    expect(
      askInput(
        { question: ' Why? ', passage: ' ', reviewerId: null },
        'a',
        'l',
        'r'
      )
    ).toEqual({
      question: 'Why?',
      passage: null,
      letterId: 'l',
      reviewerId: 'a',
      requestId: 'r',
    });
    expect(
      decisionInput(
        {
          decision: ' Object ',
          adviceFrom: ' Tax adviser ',
          adviceOn: '2026-12-29',
          adviceChannel: 'phone',
          question: '',
          passage: ' § 210 ',
        },
        'r'
      )
    ).toEqual({
      decision: 'Object',
      adviceFrom: 'Tax adviser',
      adviceOn: '2026-12-29',
      adviceChannel: 'phone',
      question: null,
      passage: '§ 210',
      requestId: 'r',
    });
  });
});

it('names the state of an entry', () => {
  const state = (over: object) =>
    reviewState(
      { state: 'open', overdue: false, dueDate: '2027-01-12', ...over } as any,
      (d) => `<${d}>`
    ).text;
  expect(state({})).toBe('Waiting, due <2027-01-12>');
  expect(state({ overdue: true })).toBe('Overdue since <2027-01-12>');
  expect(state({ dueDate: null })).toBe('Waiting for an answer');
  expect(state({ state: 'answered' })).toBe('Answered');
  expect(state({ state: 'recorded' })).toBe('Internal decision');
});
