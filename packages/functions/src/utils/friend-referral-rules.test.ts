import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  awardedCents,
  codeFromBytes,
  maybeSamePerson,
  normaliseFriendCode,
  orderUnclear,
  partnerOrder,
  validIntroductions,
  type Introduction,
} from './friend-referral-rules';

const intro = (id: string, at: string, over: Partial<Introduction> = {}) => ({
  id,
  referrerId: `r-${id}`,
  introducedAt: new Date(at),
  dayOnly: false,
  voidedAt: null,
  ...over,
});

describe('friend codes', () => {
  it('are read as people type them', () => {
    expect(normaliseFriendCode(' abcd-2345 ')).toBe('ABCD2345');
    for (const bad of ['', 'ABCD234', 'ABCD2340', 'ABCD23456', null, 7, {}])
      expect(normaliseFriendCode(bad)).toBeNull();
  });
  it('are made of letters nobody mixes up', () => {
    const code = codeFromBytes(
      Uint8Array.from({ length: 16 }, (_, i) => i * 17)
    );
    expect(normaliseFriendCode(code)).toBe(code);
    expect(CODE_ALPHABET).not.toMatch(/[01ILO]/);
  });
});

describe('which introduction counts', () => {
  const all = [
    intro('late', '2027-03-02T10:00:00Z'),
    intro('first', '2027-01-05T10:00:00Z'),
    intro('withdrawn', '2026-12-01T10:00:00Z', { voidedAt: new Date() }),
    intro('self', '2026-12-02T10:00:00Z', { referrerId: 'friend' }),
  ];
  it('the first valid one before the order, however long ago', () => {
    expect(
      validIntroductions(all, 'friend', new Date('2029-06-01T00:00:00Z')).map(
        (i) => i.id
      )
    ).toEqual(['first', 'late']);
    expect(
      validIntroductions(all, 'friend', new Date('2027-01-05T10:00:00Z'))
    ).toEqual([]);
  });
  it('is unclear when only the day is known', () => {
    const a = intro('a', '2027-01-05T00:00:00Z', { dayOnly: true });
    const b = intro('b', '2027-01-05T15:00:00Z');
    expect(orderUnclear([a, b])).toBe(true);
    expect(orderUnclear([{ ...a, dayOnly: false }, b])).toBe(false);
  });
  it('compares with a partner and never guesses', () => {
    const friend = intro('a', '2027-01-05T10:00:00Z');
    const at = (d: string | null, dayOnly = false) =>
      partnerOrder(friend, { at: d ? new Date(d) : null, dayOnly });
    expect(at('2027-01-04T10:00:00Z')).toBe('partner_first');
    expect(at('2027-01-06T10:00:00Z')).toBe('friend_first');
    expect(at('2027-01-05T00:00:00Z', true)).toBe('unclear');
    expect(at(null)).toBe('unclear');
  });
});

it('sees two accounts of one person, not a couple', () => {
  const a = {
    lastName: 'Spécimen',
    dateOfBirth: '1985-11-03',
    passportNumber: null,
  };
  expect(maybeSamePerson([a], [{ ...a, lastName: 'SPECIMEN ' }])).toBe(true);
  expect(maybeSamePerson([a], [{ ...a, dateOfBirth: '1986-01-01' }])).toBe(
    false
  );
  expect(
    maybeSamePerson(
      [{ lastName: null, dateOfBirth: null, passportNumber: 'P00 1' }],
      [{ lastName: 'X', dateOfBirth: null, passportNumber: 'p001' }]
    )
  ).toBe(true);
});

it('adds up decisions of the pension office', () => {
  const d = (
    refundAmountEur: string | null,
    awardBasis: string | null = null,
    priorAwardEur: string | null = null
  ) => ({ refundAmountEur, awardBasis, priorAwardEur });
  expect(awardedCents([d('7000.10'), d('999.90', 'additional')])).toBe(800000);
  expect(awardedCents([d('7000.00'), d('8500.00', 'cumulative')])).toBe(850000);
  expect(awardedCents([d('500.00', 'additional', '7600.00')])).toBe(810000);
  expect(awardedCents([d(null)])).toBe(0);
});
