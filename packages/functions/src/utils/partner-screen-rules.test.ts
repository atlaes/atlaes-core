import { describe, expect, it } from 'vitest';
import {
  recentQuarters,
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
  createdAt: '2026-01-01',
  withdrawnAt: withdrawn ? '2026-02-01' : null,
  withdrawnReason: null,
});

describe('Partners page wording', () => {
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
