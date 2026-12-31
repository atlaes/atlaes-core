import { describe, expect, it } from 'vitest';
import {
  confirmedMonths,
  openingStep,
  parseCheckPrefill,
} from './check-prefill';
import { decide } from './eligibility-rules';
import { touchFor } from './attribution';

const NOW = new Date(2026, 11, 31);
const parse = (q: string) => parseCheckPrefill(q, NOW);
const open = (q: string, estimate: boolean | null = null) =>
  openingStep(parse(q), estimate);
const at = (q: string, estimate: boolean | null = null) =>
  open(q, estimate).step;

describe('answers in the link', () => {
  it('reads every answer a widget can pass', () => {
    expect(
      parse(
        '?citizenship=IN&residence=United%20States&second_citizenship=none' +
          '&last_month=2023-04&german_months=38&local_pension=not-any-more' +
          '&local_pension_end=2024-01&first_month=2020-03&region=east&income=4200.50'
      )
    ).toEqual({
      secondCitizenshipKnown: true,
      form: {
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
      },
    });
  });

  it('takes a second citizenship and the 60-month answer', () => {
    expect(
      parse('citizenship=IN&second_citizenship=usa&german_months=60plus')
    ).toEqual({
      secondCitizenshipKnown: true,
      form: {
        citizenship: 'IN',
        secondCitizenship: 'US',
        showSecondCitizenship: true,
        germanMonths: '60plus',
      },
    });
    expect(parse('german_months=60').form.germanMonths).toBe('60plus');
    expect(parse('german_months=59').form.germanMonths).toBe('lt60');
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
    expect(parse(q)).toEqual({ form: {}, secondCitizenshipKnown: false });
  });

  it('keeps the current month, the last one that can count', () => {
    expect(parse('last_month=2026-12').form.lastContributionYear).toBe('2026');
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

  it('the result at once for blocked countries, back to the countries', () => {
    expect(open('citizenship=FR&residence=US')).toMatchObject({
      step: 'result',
      from: 'countries',
    });
  });

  it('work, while a second citizenship is not answered', () => {
    expect(at(both + '&last_month=2023-04')).toBe('work');
    expect(at(both + '&last_month=2023-04&second_citizenship=xx')).toBe('work');
  });

  it('the result when nothing is open; the rules decide it here', () => {
    const o = open(both + '&last_month=2023-04&second_citizenship=none');
    if (o.step !== 'result') throw new Error(o.step);
    expect(o.from).toBe('work');
    expect(decide(o.answers, NOW).result).toBe('PROCEED');
  });

  it('asks the 60-month and the local-pension question when they apply', () => {
    const us =
      'citizenship=US&residence=US&second_citizenship=none&last_month=2023-04';
    expect(at(us)).toBe('work');
    expect(at(us + '&german_months=lt60')).toBe('result');
    const tr =
      'citizenship=TR&residence=TR&second_citizenship=none&last_month=2020-04';
    expect(at(tr)).toBe('work');
    expect(at(tr + '&local_pension=not-any-more')).toBe('work');
    expect(
      at(tr + '&local_pension=not-any-more&local_pension_end=2021-01')
    ).toBe('result');
    expect(open(tr + '&local_pension=yes-currently')).toMatchObject({
      step: 'result',
      from: 'work',
    });
  });

  it('an answer to a question that does not apply counts for nothing', () => {
    const o = open(
      both +
        '&second_citizenship=none&last_month=2023-04&local_pension=yes-currently&german_months=80'
    );
    if (o.step !== 'result') throw new Error(o.step);
    expect(o.answers).toMatchObject({ localPension: null, germanMonths: null });
    expect(decide(o.answers, NOW).result).toBe('PROCEED');
  });

  it('calculator: the months belong to the estimate screen', () => {
    const us =
      'citizenship=US&residence=US&second_citizenship=none&last_month=2023-04';
    expect(at('citizenship=US&residence=US', false)).toBe('work');
    expect(at(us, false)).toBe('estimate');
    expect(open(us + '&german_months=38', true)).toMatchObject({
      step: 'result',
      from: 'estimate',
      answers: { germanMonths: 'lt60' },
    });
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
