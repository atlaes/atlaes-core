import { describe, expect, it } from 'vitest';
import {
  berlinMonth,
  daysText,
  officeLabel,
  periodOf,
  sameSelection,
  selectionLabel,
  share,
  GAP_LABEL,
  STATE_LABEL,
  tooFew,
  windowNote,
} from '../../../../apps/admin/lib/office-times-rules';
import { GAPS, LISTS, STATES } from '../services/office-times/measures';
import type { OfficeRow } from '../../../../apps/admin/lib/office-times-api';

const all = { from: null, to: null };

describe('pension office figures on the screen', () => {
  it('takes the month from Berlin and counts this month in', () => {
    const newYear = new Date('2026-12-31T23:30:00Z');
    expect(berlinMonth(newYear)).toBe('2027-01');
    expect(periodOf('12', '2027-01')).toEqual({
      from: '2026-02',
      to: '2027-01',
    });
    expect(periodOf('24', '2026-12')).toEqual({
      from: '2025-01',
      to: '2026-12',
    });
    expect(periodOf('all', '2027-01')).toEqual(all);
  });

  it('shows both numbers of a share, and none without claims', () => {
    expect(share(5, 8)).toBe('5 of 8 (62.5%)');
    expect(share(0, 3)).toBe('0 of 3 (0%)');
    expect(share(0, 0)).toBe('–');
    expect(daysText(null)).toBe('–');
    expect(daysText(1)).toBe('1 day');
    expect(daysText(40.5)).toBe('40.5 days');
  });

  it('names the claims a share does not speak for', () => {
    const w = { days: 90, within: 1, mature: 4, undated: 0, pending: 0 };
    expect(windowNote(w)).toBeNull();
    expect(windowNote({ ...w, undated: 2, pending: 3 })).toBe(
      '3 too recent, 2 without a usable date'
    );
  });

  it('marks an office with few claims, never the overall row', () => {
    const row = (key: string | null, total: number) =>
      ({ key, name: null, handling: { total } }) as OfficeRow;
    expect(tooFew(row('a', 9), 10)).toBe(true);
    expect(tooFew(row('a', 10), 10)).toBe(false);
    expect(tooFew(row(null, 2), 10)).toBe(false);
    expect(officeLabel(row(null, 2))).toBe('All offices');
    expect(officeLabel(row('none', 2))).toBe('Office not recorded');
  });

  it('has words for every state, gap and list of the server', () => {
    expect(Object.keys(STATE_LABEL).sort()).toEqual([...STATES].sort());
    expect(Object.keys(GAP_LABEL).sort()).toEqual([...GAPS].sort());
    for (const list of Object.keys(LISTS))
      expect(
        selectionLabel(
          { measure: 'handling', list, office: null, period: all },
          ''
        )
      ).not.toContain(list + ' ·');
  });

  it('says which figure a list belongs to', () => {
    const s = {
      measure: 'complaints' as const,
      list: 'within_30',
      office: 'x',
      period: { from: '2026-05', to: '2026-05' },
    };
    expect(selectionLabel(s, 'Office X')).toBe(
      'Complaints: Decided within 30 days · Office X, posted in May 2026'
    );
    expect(sameSelection(s, { ...s, period: { ...s.period } })).toBe(true);
    expect(sameSelection(s, { ...s, office: null })).toBe(false);
    expect(sameSelection(null, s)).toBe(false);
  });
});
