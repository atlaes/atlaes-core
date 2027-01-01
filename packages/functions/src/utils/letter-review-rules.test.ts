/** Rules of the full-screen letter review (apps/admin has no test runner). */
import { describe, expect, it } from 'vitest';
import {
  badges,
  caseState,
  clampPage,
  currentValue,
  evidenceOf,
  factText,
  isFreshLink,
  KIND_LABELS,
  openItems,
  otherReading,
  originalNotice,
  pdfPage,
  PERSON_LABELS,
  readingHints,
  STATE_LABELS,
  suggestedSteps,
  togglePane,
  wantsPersonToRead,
} from '../../../../apps/admin/lib/letter-review-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import {
  LETTER_KINDS,
  LETTER_STATES,
  readLetterFacts,
  REQUEST_PERSONS,
} from '../services/drv-letters/read-facts';

const date = (iso: string) => iso.split('-').reverse().join('.');
const fact = (field: any, suggested: unknown, decided?: unknown): any => ({
  field,
  suggested,
  decided: decided === undefined ? null : { value: decided, corrected: false },
  history: [],
});
const letter = {
  status: 'matched',
  channel: 'client_letter',
  nextStepStatus: 'pending' as const,
  case: { claimId: 'c1' },
  knownCase: null,
  matchMethod: 'vsnr_name',
  reading: {
    deadline: null,
    deadlineConfirmed: false,
    original: null,
    blankPages: [] as number[],
  },
};
const reading = readLetterFacts([
  'Bitte senden Sie uns Ihren Reisepass bis zum 15.01.2027.',
  'Wir haben den Antrag an die Deutsche Rentenversicherung Nord abgegeben. Sie können innerhalb eines Monats Widerspruch erheben.',
]) as any;

it('has a label for every value the reading knows', () => {
  expect(Object.keys(KIND_LABELS).sort()).toEqual([...LETTER_KINDS].sort());
  expect(Object.keys(STATE_LABELS).sort()).toEqual([...LETTER_STATES].sort());
  expect(Object.keys(PERSON_LABELS).sort()).toEqual(
    [...REQUEST_PERSONS].sort()
  );
});

describe('values', () => {
  it('a decision of a person counts, also that there is none', () => {
    expect(currentValue(fact('deadline', '2027-01-15'))).toBe('2027-01-15');
    expect(currentValue(fact('deadline', '2027-01-15', null))).toBeNull();
    expect(factText('deadline', null, date)).toBe('Not in the letter');
    expect(factText('deadline', '2027-01-15', date)).toBe('15.01.2027');
    expect(factText('requests', [], date)).toBe('Nothing');
  });

  it('says what is required, optional and in which form', () => {
    expect(
      factText(
        'requests',
        [
          { item: 'Passport', person: 'client', mandatory: true, needs: [] },
          {
            item: 'Marriage certificate',
            person: 'spouse',
            mandatory: false,
            needs: ['original'],
          },
        ],
        date
      )
    ).toBe(
      'Passport (Client, required); Marriage certificate (Spouse, optional, original)'
    );
  });

  it('shows where it stands, and what needs a person', () => {
    expect(evidenceOf('deadline', reading)[0]).toMatchObject({ page: 1 });
    expect(evidenceOf('reply_date', reading)).toEqual([]);
    const hints = readingHints(
      { ...reading, office: 'Deutsche Rentenversicherung Bund' },
      'Deutsche Rentenversicherung Nord'
    ).join('\n');
    expect(hints).toMatch(/Page 2 gives a period .* for an objection/);
    expect(hints).toMatch(/goes to Deutsche Rentenversicherung Nord/);
    expect(hints).toMatch(/On the claim the office is/);
    expect(readingHints(null, null)).toEqual([]);
  });
});

describe('what is open', () => {
  const review = {
    facts: [
      fact('kind', 'document_request'),
      fact('deadline', '2027-01-15'),
      fact('requests', reading.requests),
      fact('case', null),
    ],
    reading,
  };

  it('keeps the case apart from the kind', () => {
    expect(caseState(letter, review)).toBe('proposed');
    const confirmed = { facts: [fact('case', 'c1', 'c1')] };
    expect(caseState(letter, confirmed)).toBe('confirmed');
    // Moved since: confirmed for the other case only.
    expect(caseState({ ...letter, case: { claimId: 'c2' } }, confirmed)).toBe(
      'proposed'
    );
    expect(caseState({ ...letter, matchMethod: 'admin' }, review)).toBe(
      'confirmed'
    );
    expect(caseState({ ...letter, case: null }, review)).toBe('none');
  });

  it('lists everything until it is done, and nothing on a closed letter', () => {
    const waiting = {
      ...letter,
      reading: { ...letter.reading, original: 'needed' as const },
    };
    expect(openItems(waiting, review)).toEqual([
      'Confirm the case',
      'Have a German reader check the original',
      'Confirm the kind of letter',
      'Confirm the deadline',
      'Confirm what the office asks for',
      'Take the next step',
    ]);
    expect(openItems({ ...waiting, nextStepStatus: 'done' }, review)).toEqual(
      []
    );
    expect(openItems({ ...waiting, status: 'outside' }, review)).toEqual([]);
    const noText = { ...letter.reading, blankPages: [2] };
    expect(openItems({ ...letter, reading: noText }, review)).toContain(
      'Look at page 2: no text was found on it'
    );
  });

  it('suggests a step by the kind a person confirmed', () => {
    expect(suggestedSteps(review)[0]).toMatch(/^Ask the client for 1 required/);
    expect(
      suggestedSteps({
        facts: [fact('kind', 'document_request', 'rejection')],
      })
    ).toEqual(['Ask for an internal review', 'Check the objection deadline']);
  });
});

describe('notices', () => {
  const notice = (status: any, outcome?: any, checkRequired = true) =>
    originalNotice({
      translation: { status, checkRequired } as any,
      pages: [{}] as any,
      original: outcome ? ({ outcome } as any) : null,
    }).text;
  it('says what stops the letter', () => {
    expect(notice('off')).toMatch(/turned off.*German reader/);
    expect(notice('failed')).toMatch(/could not be translated/);
    expect(notice('running')).toMatch(/being made/);
    expect(notice('done')).toMatch(/original counts/);
    expect(notice('off', 'checked')).toMatch(/checked the original/);
    expect(notice('failed', 'legible_copy')).toMatch(/legible copy/);
    expect(notice(null)).toMatch(/before translations/);
    // While the rule is not active for the letter nothing is held up.
    for (const status of ['off', 'failed', 'incomplete', 'running'])
      expect(notice(status, undefined, false)).not.toMatch(/closed/);
    expect(
      originalNotice({
        translation: { status: 'failed', checkRequired: false } as any,
        original: null,
        pages: [],
      }).text
    ).toBe('The platform could not read this letter. Read the original.');
  });

  it('says that a letter not read yet is tried again', () => {
    const of = (checkRequired: boolean, error: string | null) =>
      originalNotice({
        translation: { status: 'waiting', error, checkRequired } as any,
        original: null,
        pages: [],
      }).text;
    expect(of(false, 'The letter could not be read')).toBe(
      'The platform could not read this letter yet and tries again by itself. Read the original.'
    );
    expect(of(true, 'The letter could not be read')).toMatch(
      /tries again by itself.*German reader can check the original now/
    );
    expect(of(false, null)).toBe('The letter is being read.');
  });

  it('marks a deadline nobody confirmed', () => {
    const b = {
      deadline: '2027-01-15',
      original: 'needed' as const,
      blankPages: [],
    };
    expect(
      badges({ ...b, deadlineConfirmed: false }, true, date).map((x) => x.text)
    ).toEqual([
      'Answer by 15.01.2027 (read, not confirmed)',
      'German reader needed',
    ]);
    expect(badges({ ...b, deadlineConfirmed: true }, false, date)).toEqual([]);
    expect(badges(null, true, date)).toEqual([]);
  });

  it('the task opens the full-screen review', () => {
    expect(
      taskTarget(
        {
          type: 'letter_original',
          source: { type: 'letter_text', id: 'l1' },
          claim: null,
          createdByRule: 'letter_without_translation',
        } as any,
        true
      )?.path
    ).toBe('/letters/l1');
  });
});

it('shows a new reading beside a confirmed value', () => {
  expect(otherReading(fact('kind', 'refund_decision'), date)).toBeNull();
  expect(otherReading(fact('kind', 'refund_decision', 'rejection'), date)).toBe(
    'Refund decision'
  );
  expect(otherReading(fact('deadline', null, '2027-01-15'), date)).toBe(
    'Not in the letter'
  );
  expect(otherReading(fact('kind', 'other', 'other'), date)).toBeNull();
  expect(otherReading(fact('reply_date', null, '2027-01-15'), date)).toBeNull();
});

describe('pages', () => {
  it('asks for a new link before the old one runs out after five minutes', () => {
    expect(isFreshLink(0, 3 * 60_000)).toBe(true);
    expect(isFreshLink(0, 4 * 60_000)).toBe(false);
  });
  it('opens the PDF at the page without thumbnails', () => {
    expect(pdfPage('https://files.example/a.pdf?sig=1#page=9', 2)).toBe(
      'https://files.example/a.pdf?sig=1#page=2&view=Fit&pagemode=none'
    );
    expect([clampPage(0, 3), clampPage(9, 3), clampPage(1, 0)]).toEqual([
      1, 3, 1,
    ]);
  });
  it('expands a side and goes back to both', () => {
    expect(togglePane('both', 'original')).toBe('original');
    expect(togglePane('original', 'translation')).toBe('translation');
    expect(togglePane('translation', 'translation')).toBe('both');
  });
});

describe('wantsPersonToRead: a letter without any text', () => {
  const page = {
    text: [true, false],
    blank: [false, true],
    picture: [false, false],
  };
  const wants = (
    status: string | null,
    pages: (keyof typeof page)[],
    outcome?: string,
    hasCase = false
  ) =>
    wantsPersonToRead(
      {
        translation: { status, error: null },
        original: outcome ? { outcome } : null,
        pages: pages.map((p) => ({
          readable: page[p][0],
          blank: page[p][1],
        })),
      } as any,
      hasCase
    );

  it('asks for a person when nothing was read, blank pages and pictures included', () => {
    expect(wants('failed', [])).toBe(true);
    expect(wants('off', ['blank'])).toBe(true);
    expect(wants('off', ['picture'])).toBe(true);
    expect(wants('done', ['blank', 'picture'])).toBe(true);
    expect(wants('failed', [], 'legible_copy')).toBe(true);
  });

  it('also for a letter from before translations, while it has no case', () => {
    expect(wants(null, [])).toBe(true);
    expect(wants(null, ['picture'])).toBe(true);
    expect(wants(null, ['text'])).toBe(false);
    expect(wants(null, [], undefined, true)).toBe(false);
  });

  it('not when text was read, while it is read, or once it was checked', () => {
    expect(wants('off', ['text', 'blank'])).toBe(false);
    expect(wants('waiting', [])).toBe(false);
    expect(wants('failed', [], 'checked')).toBe(false);
  });
});
