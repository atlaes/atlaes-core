import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  awardedCents,
  beforeOrder,
  codeFromBytes,
  maybeSamePerson,
  normaliseFriendCode,
  orderUnclear,
  partnerOrder,
  sharesAccount,
  validIntroductions,
  withoutPlus,
  type Introduction,
} from './friend-referral-rules';

const intro = (id: string, at: string, over: Partial<Introduction> = {}) => ({
  id,
  referrerId: `r-${id}`,
  introducedAt: new Date(at),
  dayOnly: false,
  confirmedAt: new Date(at),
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
    intro('unconfirmed', '2026-11-01T10:00:00Z', { confirmedAt: null }),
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
  it('the day of the order is unclear when only the day is known', () => {
    const order = new Date('2027-01-05T09:00:00Z');
    const on = (d: string, dayOnly = true) =>
      beforeOrder({ introducedAt: new Date(d), dayOnly }, order);
    expect(on('2027-01-04T00:00:00Z')).toBe('yes');
    expect(on('2027-01-05T00:00:00Z')).toBe('unclear');
    expect(on('2027-01-06T00:00:00Z')).toBe('no');
    expect(on('2027-01-05T08:00:00Z', false)).toBe('yes');
    expect(on('2027-01-05T10:00:00Z', false)).toBe('no');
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
    vsnr: null,
  };
  expect(maybeSamePerson([a], [{ ...a, lastName: 'SPECIMEN ' }])).toBe(true);
  expect(maybeSamePerson([a], [{ ...a, dateOfBirth: '1986-01-01' }])).toBe(
    false
  );
  expect(
    maybeSamePerson(
      [
        {
          lastName: null,
          dateOfBirth: null,
          passportNumber: 'P00 1',
          vsnr: null,
        },
      ],
      [{ lastName: 'X', dateOfBirth: null, passportNumber: 'p001', vsnr: null }]
    )
  ).toBe(true);
});

it('knows one insurance number, one account and one mailbox', () => {
  const none = { lastName: null, dateOfBirth: null, passportNumber: null };
  expect(
    maybeSamePerson(
      [{ ...none, vsnr: '00 000000 A 000' }],
      [{ ...none, vsnr: '00000000a000' }]
    )
  ).toBe(true);
  expect(
    maybeSamePerson([{ ...none, vsnr: null }], [{ ...none, vsnr: null }])
  ).toBe(false);
  expect(sharesAccount([null, '0000 1111'], ['00001111'])).toBe(true);
  expect(sharesAccount([null, ''], [null, '', undefined])).toBe(false);
  expect(withoutPlus('Ana+2@example.com')).toBe('ana@example.com');
  expect(withoutPlus('ana@example.com')).toBeNull();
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
