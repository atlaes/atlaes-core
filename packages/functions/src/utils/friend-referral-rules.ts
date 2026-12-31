/**
 * Friend referrals (launch handover v1.2 ch. 10, task 131): the rules
 * without a database. A client introduces a friend with a personal code;
 * when the friend's pension refund is high enough, one reward falls due. A
 * manager decides on it, and it is paid outside the platform.
 */

/** The current programme terms, kept with every reward. */
export const REWARD_CENTS = 50_00;
export const MIN_REFUND_CENTS = 8_000_00;
export const REWARD_CURRENCY = 'EUR';

/** Without 0/O, 1/I/L: the code is read out and typed in. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 8;

/** Where the friend used the code; `staff`: written down by the team. */
export const FRIEND_ENTRIES = [
  'reminder',
  'review',
  'signup',
  'account',
  'staff',
] as const;
export type FriendEntry = (typeof FRIEND_ENTRIES)[number];

export type FriendRewardStatus = 'review' | 'held' | 'approved' | 'declined';

export interface EndedApproval {
  /** When it ended, as an ISO timestamp like the next one. */
  at: string;
  approvedAt: string | null;
  approvedBy: string | null;
  note: string | null;
}

/** `open`: a manager still has to decide. */
export type Recovery = 'open' | 'get_back' | 'keep';

/** Why a reward is held until a manager has looked at it. */
export const HOLD_REASONS = {
  partner: 'A partner also introduced this person',
  same_person: 'Referrer and friend may be the same person',
  same_account: 'Referrer and friend use the same bank account',
  two_referrers: 'More than one client introduced this person',
  order_unclear: 'Two clients introduced this person on the same day',
  order_day: 'The introduction is from the day of the order, without a time',
  conflict: 'Somebody of the team reported a conflict',
  refund_gone:
    'The refund was cancelled, withdrawn or paid back, or it is below the minimum',
} as const;
export type HoldReason = keyof typeof HOLD_REASONS;

/** "abcd-2345" or "ABCD 2345" → "ABCD2345"; null: no code. */
export function normaliseFriendCode(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH &&
    [...code].every((c) => CODE_ALPHABET.includes(c))
    ? code
    : null;
}

export function codeFromBytes(bytes: Uint8Array): string {
  return Array.from(bytes.slice(0, CODE_LENGTH), (b) =>
    CODE_ALPHABET.charAt(b % CODE_ALPHABET.length)
  ).join('');
}

const BERLIN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
});
const berlinDay = (d: Date) => BERLIN_DAY.format(d);

export interface Introduction {
  id: string;
  referrerId: string;
  introducedAt: Date;
  dayOnly: boolean;
  /**
   * When the person themself used the code in their own account, or staff
   * vouched for it. Null: somebody typed their address into a form.
   */
  confirmedAt: Date | null;
  voidedAt: Date | null;
}

/** `unclear`: the day of the order, and only the day is known. */
export function beforeOrder(
  i: Pick<Introduction, 'introducedAt' | 'dayOnly'>,
  firstOrderAt: Date | null
): 'yes' | 'no' | 'unclear' {
  if (!firstOrderAt) return 'yes';
  if (!i.dayOnly) return i.introducedAt < firstOrderAt ? 'yes' : 'no';
  const [day, order] = [berlinDay(i.introducedAt), berlinDay(firstOrderAt)];
  return day === order ? 'unclear' : day < order ? 'yes' : 'no';
}

/**
 * The introductions that can earn a reward, the first one first: confirmed,
 * not taken back, not by the person themself, and before their first order.
 */
export function validIntroductions<T extends Introduction>(
  all: T[],
  friendUserId: string,
  firstOrderAt: Date | null
): T[] {
  return all
    .filter(
      (i) =>
        !!i.confirmedAt &&
        !i.voidedAt &&
        i.referrerId !== friendUserId &&
        beforeOrder(i, firstOrderAt) !== 'no'
    )
    .sort(
      (a, b) =>
        a.introducedAt.getTime() - b.introducedAt.getTime() ||
        (a.id < b.id ? -1 : 1)
    );
}

/** Same day, and for one of them only the day is known. */
const unclear = (
  a: Pick<Introduction, 'introducedAt' | 'dayOnly'>,
  b: Pick<Introduction, 'introducedAt' | 'dayOnly'>
) =>
  (a.dayOnly || b.dayOnly) &&
  berlinDay(a.introducedAt) === berlinDay(b.introducedAt);

export const orderUnclear = (valid: Introduction[]): boolean =>
  valid.length > 1 && valid.slice(1).some((i) => unclear(valid[0], i));

export type PartnerOrder = 'friend_first' | 'partner_first' | 'unclear';

/** Who came first. A partner without a recorded date is never guessed. */
export function partnerOrder(
  friend: Pick<Introduction, 'introducedAt' | 'dayOnly'>,
  partner: { at: Date | null; dayOnly: boolean }
): PartnerOrder {
  if (!partner.at) return 'unclear';
  const other = { introducedAt: partner.at, dayOnly: partner.dayOnly };
  if (unclear(friend, other)) return 'unclear';
  return friend.introducedAt < partner.at ? 'friend_first' : 'partner_first';
}

export interface PersonFacts {
  lastName: string | null;
  dateOfBirth: string | null;
  passportNumber: string | null;
  /** Pension insurance number. */
  vsnr: string | null;
}
const plain = (s: string | null) =>
  (s ?? '')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** Two accounts that look like one person. */
export function maybeSamePerson(a: PersonFacts[], b: PersonFacts[]): boolean {
  return a.some((x) =>
    b.some(
      (y) =>
        (!!plain(x.passportNumber) &&
          plain(x.passportNumber) === plain(y.passportNumber)) ||
        (!!plain(x.vsnr) && plain(x.vsnr) === plain(y.vsnr)) ||
        (!!x.dateOfBirth &&
          x.dateOfBirth === y.dateOfBirth &&
          !!plain(x.lastName) &&
          plain(x.lastName) === plain(y.lastName))
    )
  );
}

/** One account number in both lists; nothing says which one. */
export function sharesAccount(
  a: (string | null | undefined)[],
  b: (string | null | undefined)[]
): boolean {
  const known = new Set(a.map((n) => plain(n ?? null)).filter(Boolean));
  return b.some((n) => known.has(plain(n ?? null)));
}

/** "ana+2@example.com" → "ana@example.com"; null: no such address. */
export function withoutPlus(email: string): string | null {
  const m = /^([^+@]+)\+[^@]*(@.+)$/.exec(email.trim().toLowerCase());
  return m ? m[1] + m[2] : null;
}

export function groupBy<T, K>(items: T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const known = groups.get(keyOf(item));
    if (known) known.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

/** For comparing days as staff read them. */
export const earlierDay = (a: Date, b: Date): boolean =>
  berlinDay(a) < berlinDay(b);

export const toCents = (amount: string | number | null): number =>
  Math.round(Number(amount ?? 0) * 100);

/**
 * What the pension office granted in all, from the published decisions in
 * order: a further decision is the additional amount or the new total.
 */
export function awardedCents(
  decisions: {
    refundAmountEur: string | null;
    awardBasis: string | null;
    priorAwardEur: string | null;
  }[]
): number {
  let total = 0;
  for (const d of decisions) {
    if (d.refundAmountEur === null) continue;
    const amount = toCents(d.refundAmountEur);
    total =
      d.awardBasis === 'additional'
        ? (d.priorAwardEur === null ? total : toCents(d.priorAwardEur)) + amount
        : amount;
  }
  return total;
}

export const isOpenReward = (status: FriendRewardStatus): boolean =>
  status === 'review' || status === 'held';
