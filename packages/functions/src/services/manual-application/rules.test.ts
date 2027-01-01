import { describe, expect, it } from 'vitest';
import {
  needsOtherForm as rule,
  OTHER_COUNTRIES_FROM,
  type FormFacts,
} from './rules';

const DAY = 86_400_000;
const days = (n: number) => new Date(OTHER_COUNTRIES_FROM.getTime() + n * DAY);
/** As on staging: the update came before the wider rule. */
const needsOtherForm = (facts: FormFacts) => rule(facts, days(-3));

const claim = (
  nationality: string | null,
  currentCountry: string | null,
  submittedAt: Date | null = OTHER_COUNTRIES_FROM
) => ({ nationality, currentCountry, submittedAt });

describe('who applies on another form than the V0901', () => {
  it.each([
    ['TR', 'TR'],
    ['Turkish', 'Türkiye'],
    ['Turkey', 'Turkey'],
    ['TUR', 'TUR'],
    ['TR', 'CH'],
    ['Turkish', 'United States'],
    ['TR', 'FR'],
  ])('a Turkish citizen outside Germany: %s, %s', (nationality, country) => {
    expect(needsOtherForm(claim(nationality, country))).toBe(true);
  });

  it.each([
    ['a Turkish citizen in Germany', 'TR', 'DE'],
    ['a Turkish citizen in Germany, in words', 'Turkish', 'Germany'],
    ['another citizen in Türkiye', 'IN', 'TR'],
    ['neither', 'IN', 'IN'],
  ])('not %s', (_who, nationality, country) => {
    expect(needsOtherForm(claim(nationality, country))).toBe(false);
  });

  it.each([
    [null, 'TR'],
    ['TR', null],
    ['', 'TR'],
    ['TR', 'somewhere'],
    [null, null],
  ])('a missing or unreadable value says no: %s, %s', (n, c) => {
    expect(needsOtherForm(claim(n, c))).toBe(false);
  });

  it.each([
    [
      'submitted before the wider rule',
      new Date(OTHER_COUNTRIES_FROM.getTime() - 1),
    ],
    ['without a submission date', null],
  ])('a claim %s: only Türkiye counts', (_, submitted) => {
    expect(needsOtherForm(claim('TR', 'CH', submitted))).toBe(false);
    expect(needsOtherForm(claim('TR', 'TR', submitted))).toBe(true);
  });

  it.each([
    ['an update start after the submission', days(3), days(10), false],
    ['the update start itself', days(10), days(10), true],
    ['both dates passed', days(11), days(10), true],
    ['no update start', days(11), null, false],
  ])('another country, %s', (_, submitted, start, needed) => {
    expect(rule(claim('TR', 'CH', submitted), start)).toBe(needed);
    expect(rule(claim('TR', 'TR', submitted), start)).toBe(true);
  });

  it('dual citizenship: the one of the passport on the claim counts', () => {
    expect(needsOtherForm(claim('Turkish', 'Turkey'))).toBe(true);
    expect(needsOtherForm(claim('Serbian', 'Turkey'))).toBe(false);
  });

  describe('survivor claim', () => {
    const survivor = (own: string, late: string | null, country: string) => ({
      claimType: 'surviving_spouse',
      nationality: own,
      currentCountry: country,
      submittedAt: OTHER_COUNTRIES_FROM,
      lateSpouse: late ? { nationality: late } : null,
    });
    it('the citizenship of either spouse is enough', () => {
      expect(needsOtherForm(survivor('TR', 'IN', 'TR'))).toBe(true);
      expect(needsOtherForm(survivor('IN', 'TR', 'TR'))).toBe(true);
      expect(needsOtherForm(survivor('IN', null, 'TR'))).toBe(false);
    });
    it('the applicant has to live outside Germany', () => {
      expect(needsOtherForm(survivor('TR', 'TR', 'IN'))).toBe(true);
      expect(needsOtherForm(survivor('IN', 'TR', 'US'))).toBe(true);
      expect(needsOtherForm(survivor('TR', 'TR', 'DE'))).toBe(false);
    });
    it('a late spouse on an ordinary claim says nothing', () => {
      expect(
        needsOtherForm({ ...survivor('IN', 'TR', 'TR'), claimType: 'own' })
      ).toBe(false);
    });
  });
});
