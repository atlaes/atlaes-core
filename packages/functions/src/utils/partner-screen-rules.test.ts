import { describe, expect, it } from 'vitest';
import {
  choiceText,
  friendLines,
  mustChoose,
  recentQuarters,
  termsChangeText,
  termsLines,
  shortName,
  termsState,
  termsText,
} from '../../../../apps/admin/lib/partner-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';

const view = {
  status: 'complete' as const,
  missing: [],
  ratePercent: '20.00',
  rateEur: null,
  countedEvent: 'refund_completed' as const,
  startsOn: '2026-01-01',
  note: null,
};
const row = (id: string, startsOn: string | null, withdrawn = false) => ({
  id,
  placement: null,
  ratePercent: null,
  rateEur: null,
  countedEvent: null,
  startsOn,
  note: null,
  backdatedReason: null,
  createdAt: '2026-01-01',
  withdrawnAt: withdrawn ? '2026-02-01' : null,
  withdrawnReason: null,
});

describe('Partners page wording', () => {
  it('names each part of a quarter and what was changed afterwards', () => {
    const same = (d: string) => d.slice(0, 10);
    const part = { from: '2026-04-01', to: '2026-05-14', terms: view };
    expect(termsLines([part], same)[0].text).toBe(termsText(view));
    expect(
      termsLines(
        [part, { ...part, from: '2026-05-15', to: '2026-06-30' }],
        same
      ).map((l) => l.text)
    ).toEqual([
      `2026-04-01 to 2026-05-14: ${termsText(view)}`,
      `2026-05-15 to 2026-06-30: ${termsText(view)}`,
    ]);
    const text = termsChangeText(
      {
        action: 'added',
        at: '2026-08-03T10:00:00Z',
        by: 'Test Manager',
        reason: 'Contract signed late',
        placement: null,
        terms: view,
      },
      same
    );
    expect(text).toContain('Terms from 2026-01-01 (');
    expect(text).toContain(
      'were entered on 2026-08-03 by Test Manager. Reason: Contract signed late'
    );
  });

  it('says what is missing instead of a rate', () => {
    expect(termsText(view)).toBe(
      '20% of our service fee without VAT · A refund the client confirmed'
    );
    expect(
      termsText({ ...view, status: 'missing', missing: ['rate', 'start_date'] })
    ).toBe('Terms missing: rate, start date');
  });

  it('names the version that applies', () => {
    const all = [
      row('a', '2026-01-01'),
      row('b', '2026-06-01'),
      row('c', '2027-06-01'),
      row('d', null),
      row('e', '2026-07-01', true),
    ];
    expect(all.map((t) => termsState(t, all, '2026-12-31'))).toEqual([
      'earlier',
      'current',
      'from later',
      'no start date',
      'withdrawn',
    ]);
  });

  it('lists quarters backwards over the year', () => {
    expect(recentQuarters('2027-01-01', 3)).toEqual([
      '2027-Q1',
      '2026-Q4',
      '2026-Q3',
    ]);
    expect(recentQuarters('2026-12-31', 1)).toEqual(['2026-Q4']);
  });

  it('makes a short name the backend accepts', () => {
    expect(shortName('Café 24 Online!')).toBe('cafe24online');
    expect(shortName('24 Expats')).toBe('expats');
  });

  it('opens a partner conflict on the claim', () => {
    const task = {
      type: 'partner_conflict',
      claim: { id: 'c1' },
      source: { type: 'partner_hold', id: 'c1' },
    } as unknown as Parameters<typeof taskTarget>[0];
    expect(taskTarget(task, true)).toMatchObject({
      path: '/claims/c1',
      hash: 'partner',
    });
  });
});

describe('a friend and a partner on one claim', () => {
  const friend = {
    state: 'running' as const,
    blocksPartner: true,
    settledOn: null,
  };
  const open = { resolvedAt: null, counts: null };
  const forFriend = { resolvedAt: '2027-01-02', counts: 'friend' as const };
  const text = (...a: Parameters<typeof friendLines>) =>
    friendLines(...a).join(' ');

  it('says where the claim stands and what is still needed', () => {
    expect(friendLines(null, friend, [])).toEqual([]);
    expect(friendLines('creet', null, [open])).toEqual([]);
    expect(text('creet', friend, [open])).toMatch(
      /not complete.*nobody until a manager decides/
    );
    expect(text('creet', friend, [])).toMatch(/gets a task/);
    expect(text('creet', friend, [forFriend])).toMatch(
      /friend counts.*decline the friend's reward or withdraw/
    );
    const paid = {
      ...friend,
      state: 'approved' as const,
      settledOn: '2027-01-03',
    };
    expect(text('creet', paid, [forFriend])).toMatch(/paid on 2027-01-03/);
    expect(text('creet', paid, [forFriend])).not.toMatch(/To change this/);
    const small = {
      ...friend,
      state: 'no_reward' as const,
      blocksPartner: false,
    };
    expect(text('creet', small, [])).toMatch(
      /cannot earn a reward.*counts for the partner\.$/
    );
    expect(text('creet', small, [open])).toMatch(/once a manager/);
  });

  it('asks who counts only when both could', () => {
    expect(mustChoose('creet', friend)).toBe(true);
    expect(mustChoose(null, friend)).toBe(false);
    expect(mustChoose('creet', { ...friend, blocksPartner: false })).toBe(
      false
    );
    expect(choiceText(friend).partner).toMatch(/withdrawn/);
    expect(choiceText({ ...friend, state: 'undecided' }).partner).toMatch(
      /declined/
    );
    expect(
      choiceText({ ...friend, state: 'approved', settledOn: '2027-01-03' })
        .partner
    ).toBeNull();
  });
});
