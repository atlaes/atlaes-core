import { describe, expect, it } from 'vitest';
import { checkAnswers, estimateFieldsOf, toYearMonth } from './check-answers';
import {
  confirmedMonths,
  openingStep,
  parseCheckPrefill,
  secondFromLink,
  withoutAnswers,
  type CheckPrefill,
} from './check-prefill';
import { decide } from './eligibility-rules';
import { touchFor } from './attribution';

const NOW = new Date(2026, 11, 31);
const parse = (q: string) => parseCheckPrefill(q, NOW);

/** The page's form with what the link or the visitor put in. */
const formOf = (filled: CheckPrefill) => ({
  citizenship: '',
  secondCitizenship: '',
  showSecondCitizenship: false,
  residence: '',
  lastContributionMonth: '',
  lastContributionYear: '',
  localPension: '' as const,
  localPensionEndMonth: '',
  localPensionEndYear: '',
  germanMonths: '' as const,
  firstContributionMonth: '',
  firstContributionYear: '',
  contributionMonths: '',
  monthsEdited: false,
  region: 'west' as const,
  salary: '',
  ...filled,
});
/** The page's answers; `calc` = with the estimate screen. */
const page = (filled: CheckPrefill, calc = false) => {
  const form = formOf(filled);
  const last = toYearMonth(
    form.lastContributionMonth,
    form.lastContributionYear
  );
  const estimate = estimateFieldsOf(form, last);
  return {
    estimate,
    answers: checkAnswers(
      form,
      last,
      calc ? { months: estimate.months } : null
    ),
  };
};
const at = (q: string) => openingStep(parse(q), page(parse(q)).answers);

describe('answers in the link', () => {
  it('reads every answer a widget can pass', () => {
    expect(
      parse(
        '?citizenship=IN&residence=United%20States&second_citizenship=none' +
          '&last_month=2023-04&german_months=38&local_pension=not-any-more' +
          '&local_pension_end=2024-01&first_month=2020-03&region=east&income=4200.50'
      )
    ).toEqual({
      citizenship: 'IN',
      residence: 'US',
      lastContributionMonth: '4',
      lastContributionYear: '2023',
      germanMonths: 'lt60',
      contributionMonths: '38',
      monthsEdited: true,
      localPension: 'not-any-more',
      localPensionEndMonth: '1',
      localPensionEndYear: '2024',
      firstContributionMonth: '3',
      firstContributionYear: '2020',
      region: 'east',
      salary: '4200.50',
    });
  });

  it('takes a second citizenship and the 60-month answer', () => {
    expect(
      parse(
        'citizenship=IN&residence=AR&second_citizenship=usa&german_months=60plus'
      )
    ).toEqual({
      citizenship: 'IN',
      residence: 'AR',
      secondCitizenship: 'US',
      showSecondCitizenship: true,
      germanMonths: '60plus',
      region: '',
    });
    expect(parse('german_months=60').germanMonths).toBe('60plus');
    expect(parse('german_months=59').germanMonths).toBe('lt60');
  });

  it.each([
    'citizenship=Atlantis&residence=ZZ',
    'second_citizenship=maybe',
    'last_month=2027-01',
    'last_month=2023-13',
    'last_month=04/2023',
    'last_month=1949-12',
    'local_pension=yes',
    'local_pension_end=2027-02',
    'german_months=0',
    'german_months=601',
    'german_months=-3',
    'german_months=12.5',
    'german_months=<script>',
    'first_month=1974-12',
    'region=north',
    'income=0',
    'income=1e9',
    'income=99999999',
    'result=PROCEED&fileFrom=2020-01-01&attested=1',
    '',
  ])('ignores %s', (q) => {
    expect(parse(q)).toEqual({});
  });

  it('drops a second citizenship without two valid countries', () => {
    for (const q of [
      'citizenship=US',
      'residence=US',
      'citizenship=US&residence=Atlantis',
      'citizenship=ZZ&residence=US',
    ])
      expect(
        parse(q + '&second_citizenship=IT').secondCitizenship
      ).toBeUndefined();
  });

  it('hands a second citizenship to the work screen for its own countries', () => {
    const link = parse('citizenship=US&residence=US&second_citizenship=IT');
    const now = { citizenship: 'US', residence: 'US', secondCitizenship: '' };
    expect(secondFromLink(link, now)).toEqual({
      secondCitizenship: 'IT',
      showSecondCitizenship: true,
    });
    expect(secondFromLink(link, { ...now, residence: 'AR' })).toEqual({});
    expect(secondFromLink(link, { ...now, secondCitizenship: 'UY' })).toEqual(
      {}
    );
  });

  it('keeps the current month, the last one that can count', () => {
    expect(parse('last_month=2026-12').lastContributionYear).toBe('2026');
  });
});

describe('the screen the check opens on', () => {
  const both = 'citizenship=AR&residence=AR';

  it('countries, while one is missing or not known', () => {
    expect(at('citizenship=AR&last_month=2023-04')).toBe('countries');
    expect(at('citizenship=AR&residence=Atlantis')).toBe('countries');
  });

  it('work, as today, with the two countries only', () => {
    expect(at(both)).toBe('work');
  });

  it('the result at once for blocked countries', () => {
    expect(at('citizenship=FR&residence=US')).toBe('result');
  });

  it('a complete link: the filled-in work screen, never the result', () => {
    expect(at(both + '&second_citizenship=none&last_month=2023-04')).toBe(
      'work'
    );
    expect(
      at(
        'citizenship=US&residence=US&second_citizenship=none&last_month=2023-04' +
          '&german_months=38&first_month=2020-03&region=west&income=4000'
      )
    ).toBe('work');
  });

  it('an answer that would refuse is shown first too', () => {
    expect(at('citizenship=TR&residence=TR&local_pension=yes-currently')).toBe(
      'work'
    );
    expect(at(both + '&second_citizenship=FR')).toBe('work');
    // Residence India is refused only without Indian citizenship: asked
    // first, unless the link names another one.
    expect(at('citizenship=US&residence=IN')).toBe('countries');
    expect(at('citizenship=US&residence=IN&second_citizenship=PH')).toBe(
      'result'
    );
    expect(at('citizenship=US&residence=IN&second_citizenship=IN')).toBe(
      'work'
    );
  });

  it('stays, without a result, when a country was changed while it loaded', () => {
    const blocked = parse('citizenship=FR&residence=US');
    const now = (c: CheckPrefill) =>
      openingStep(blocked, page({ ...blocked, ...c }).answers);
    expect(now({})).toBe('result');
    expect(now({ citizenship: 'AR' })).toBe('countries');
    expect(now({ residence: 'AR' })).toBe('countries');
    expect(now({ citizenship: '' })).toBe('countries');
    expect(
      openingStep(
        parse(both),
        page({ citizenship: 'FR', residence: 'AR' }).answers
      )
    ).toBe('countries');
  });
});

describe('a link never decides differently from the same answers typed', () => {
  const us = 'citizenship=US&residence=US&second_citizenship=none&income=4000';
  // Review of 31 Dec 2026, finding A1: a 160-month span without
  // german_months used to open on PROCEED.
  it.each([
    ['&first_month=2010-01', 160, 'NOT_NOW'],
    ['&first_month=2010-01&german_months=lt60', 160, 'NOT_NOW'],
    ['&first_month=2020-03&german_months=60plus', 38, 'PROCEED'],
  ])('calculator, %s', (q, months, result) => {
    const link = parse(us + '&last_month=2023-04' + q);
    expect(openingStep(link, page(link, true).answers)).toBe('work');
    const typed: CheckPrefill = {
      citizenship: 'US',
      residence: 'US',
      lastContributionMonth: '4',
      lastContributionYear: '2023',
      firstContributionMonth: link.firstContributionMonth,
      firstContributionYear: link.firstContributionYear,
      salary: '4000',
    };
    const fromLink = page(link, true);
    expect(fromLink.answers).toEqual(page(typed, true).answers);
    expect(fromLink.estimate.months).toBe(months);
    expect(decide(fromLink.answers, NOW).result).toBe(result);
  });

  it('an answer to a question that does not apply counts for nothing', () => {
    const { answers } = page(
      parse(
        'citizenship=AR&residence=AR&last_month=2023-04' +
          '&local_pension=yes-currently&german_months=80'
      )
    );
    expect(answers).toMatchObject({ localPension: null, germanMonths: null });
    expect(decide(answers, NOW).result).toBe('PROCEED');
  });

  it('a region the link leaves out is asked, not west', () => {
    const q = us + '&first_month=2020-03&last_month=2023-04';
    expect(parse(q).region).toBe('');
    expect(page(parse(q), true).estimate.valid).toBe(false);
    expect(page(parse(q + '&region=north'), true).estimate.valid).toBe(false);
    expect(page(parse(q + '&region=east'), true).estimate.valid).toBe(true);
  });
});

describe('exact months for the sign-up record', () => {
  const form = { contributionMonths: '38', monthsEdited: true };
  it('only while they agree with the answer on screen', () => {
    expect(confirmedMonths(form, 'lt60')).toBe(38);
    expect(confirmedMonths(form, null)).toBe(38);
    expect(confirmedMonths(form, '60plus')).toBeNull();
    expect(confirmedMonths({ ...form, monthsEdited: false }, null)).toBeNull();
  });
});

it('the answers leave the partner attribution alone', () => {
  const tags = 'via=partner&placement=box-1&embed_host=partner.example';
  const answers =
    '&citizenship=IN&residence=US&last_month=2023-04&german_months=38';
  const touch = (search: string) =>
    touchFor({
      pathname: '/check/3-step',
      search,
      referrer: 'https://widgets.atlaes.de/',
      host: 'www.germanypensionrefund.com',
      now: NOW,
    });
  expect(touch('?' + tags + answers)).toEqual(touch('?' + tags));
  expect(touch('?' + answers.slice(1))).toBeNull();
});

describe('the address after the answers were read', () => {
  it('loses every answer a link can carry', () => {
    expect(
      withoutAnswers(
        '?citizenship=US&residence=US&second_citizenship=IT&last_month=2020-04' +
          '&german_months=38&local_pension=no&local_pension_end=2020-05' +
          '&first_month=2018-01&region=west&income=4000'
      )
    ).toBe('');
  });
  it('keeps the rest exactly as written', () => {
    const rest = '?mode=calc&utm_source=a%20b+c&placement=x&gclid=Q&via=p';
    expect(withoutAnswers(rest)).toBe(rest);
    expect(withoutAnswers(rest + '&residence=IN')).toBe(rest);
    expect(withoutAnswers('')).toBe('');
  });
});
