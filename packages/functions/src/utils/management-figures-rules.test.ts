/** Words of the management figures; apps/admin has no test runner. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ESTIMATE_LABELS,
  LIMITS,
  amountOf,
  changeText,
  comparisonText,
  dayOfMonth,
  euros,
  queryOf,
  windowText,
  type Period,
} from '../../../../apps/admin/lib/management-figures-rules';
import { ESTIMATE_BASES } from '../services/management-figures/pipeline-rules';

const period: Period = {
  kind: 'month',
  firstDay: '2026-12-01',
  lastDay: '2026-12-31',
  running: true,
  current: { from: '2026-12-01T00:00:00', to: '2026-12-29T15:00:00' },
  previous: { from: '2026-11-01T00:00:00', to: '2026-11-29T15:00:00' },
};

describe('management figures', () => {
  it('writes money from whole cents', () => {
    expect(euros(0)).toBe('€0.00');
    expect(euros(5)).toBe('€0.05');
    expect(euros(123456789)).toBe('€1,234,567.89');
    expect(euros(-250050)).toBe('−€2,500.50');
  });

  it('shows both windows and the count before', () => {
    expect(windowText(period.current)).toBe('1 Dec – 29 Dec 2026, to 15:00');
    expect(windowText(period.current, true)).toBe('1 Dec – 29 Dec 2026');
    expect(comparisonText({ kind: 'percent', percent: 20 }, 50, period)).toBe(
      '+20% · 50 in 1 Nov – 29 Nov 2026, to 15:00'
    );
    expect(comparisonText({ kind: 'unavailable' }, null, period, true)).toBe(
      'Unavailable: no records for 1 Nov – 29 Nov 2026'
    );
  });

  it('names whole periods, single days and a change of the year', () => {
    expect(
      windowText({ from: '2026-02-01T00:00:00', to: '2026-03-01T00:00:00' })
    ).toBe('1 Feb – 28 Feb 2026');
    expect(
      windowText({ from: '2026-12-28T00:00:00', to: '2027-01-04T00:00:00' })
    ).toBe('28 Dec 2026 – 3 Jan 2027');
    expect(
      windowText({ from: '2026-12-28T00:00:00', to: '2026-12-28T09:05:00' })
    ).toBe('28 Dec 2026, to 09:05');
  });

  it('names a change that is no percentage', () => {
    expect(changeText({ kind: 'new' })).toBe('New');
    expect(changeText({ kind: 'none' })).toBe('No change');
    expect(changeText({ kind: 'unavailable' })).toBe('Unavailable');
    expect(changeText({ kind: 'percent', percent: -12.5 })).toBe('−12.5%');
    expect(changeText({ kind: 'percent', percent: 0 })).toBe('0%');
  });

  it('keeps every filter that is set', () => {
    expect(
      queryOf({
        period: 'month',
        source: 'partner:creet',
        detail: undefined,
        affiliates: false,
        page: 2,
      })
    ).toEqual({ period: 'month', source: 'partner:creet', page: '2' });
  });

  it('reads an amount as typed, and no other text', () => {
    expect(amountOf('12,345.60')).toBe(12345.6);
    expect(amountOf(' €500 ')).toBe(500);
    // A German comma would turn 500 into 50000.
    for (const t of ['', '0', '-5', '500,00', '1.234,56', '1.234', '5e3'])
      expect(amountOf(t)).toBeNull();
  });

  it('names every source the server knows', () => {
    expect(Object.keys(ESTIMATE_LABELS)).toEqual([...ESTIMATE_BASES]);
  });

  it('says under each figure what it does not cover', () => {
    const lines = (k: keyof typeof LIMITS) => LIMITS[k].join('\n');
    expect(lines('refunds')).toMatch(/external payment sheet/);
    expect(lines('refunds')).toMatch(/old process/);
    expect(lines('refunds')).toMatch(/takes back/);
    expect(lines('refunds')).toMatch(/two credits/);
    expect(lines('leads')).toMatch(/without a claim or an enquiry/);
    expect(lines('revenue')).toMatch(/Lexware by a cent/);
    expect(lines('pipeline')).toMatch(/no forecast by date/);
    expect(lines('pipeline')).toMatch(/old mandates/);
    for (const k of ['refunds', 'leads', 'revenue', 'pipeline'] as const) {
      expect(lines(k)).toMatch(/Test (and staff )?accounts are left out/);
      const block = {
        refunds: 'Refund',
        leads: 'Lead',
        revenue: 'Revenue',
        pipeline: 'Pipeline',
      }[k];
      expect(
        readFileSync(
          join(
            __dirname,
            `../../../../apps/admin/components/management/${block}FiguresBlock.tsx`
          ),
          'utf8'
        )
      ).toContain(`<Limits lines={LIMITS.${k}} />`);
    }
  });

  it('takes today for the current month, else its last day', () => {
    // Still December in UTC, January in Berlin.
    const now = new Date('2026-12-31T23:30:00Z');
    expect(dayOfMonth('2027-01', now)).toBeUndefined();
    expect(dayOfMonth('2026-12', now)).toBe('2026-12-31');
    expect(dayOfMonth('2026-02', now)).toBe('2026-02-28');
  });
});
