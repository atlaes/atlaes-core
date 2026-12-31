import { describe, expect, it } from 'vitest';
import {
  METRICS,
  blocksAt,
  bucketLabel,
  dashboardHref,
  dayOfMonth,
  eurText,
  metricLabel,
  monthLabel,
  monthOptions,
  dayText,
  observedText,
  parseScope,
  periodText,
  recordsHref,
  shareText,
  yearUpTo,
} from '../../../../apps/admin/lib/management-rules';
import {
  monitorHref,
  monitorLabel,
} from '../../../../apps/admin/lib/law-firm-monitor-rules';
import { SECTION_METRICS } from '../services/management/rules';

// 1 January 2027 in Berlin, still December in UTC.
const newYear = new Date('2026-12-31T23:30:00Z');
const now = new Date('2026-12-29T14:00:00Z');
const query = (href: string) => new URLSearchParams(href.split('?')[1]);

describe('service and month', () => {
  it('starts with the pension refund and this month in Berlin', () => {
    expect(parseScope(new URLSearchParams(), now)).toEqual({
      service: 'gpr',
      month: '2026-12',
    });
    expect(parseScope(new URLSearchParams(), newYear).month).toBe('2027-01');
    expect(
      parseScope(new URLSearchParams('service=other&month=2027-05'), now)
    ).toEqual({ service: 'gpr', month: '2026-12' });
    expect(monthOptions(newYear).slice(0, 2)).toEqual(['2027-01', '2026-12']);
    expect(monthOptions(newYear).at(-1)).toBe('2026-01');
  });

  it('keeps the choice on the way to a list, over its pages and back', () => {
    const scope = { service: 'company_pension', month: '2026-11' } as const;
    const list = recordsHref('open_eligibility', scope, {
      bucket: 'm4',
      page: 3,
    });
    expect(Object.fromEntries(query(list))).toEqual({
      metric: 'open_eligibility',
      service: 'company_pension',
      month: '2026-11',
      bucket: 'm4',
      page: '3',
    });
    expect(parseScope(query(list), now)).toEqual(scope);
    expect(parseScope(query(dashboardHref(scope)), now)).toEqual(scope);
    expect(query(dashboardHref(scope)).get('tab')).toBe('management');
  });

  it('the law firm figures follow the month', () => {
    const t = { postingDays: 7, lettersDays: 7, statementsDays: 7 };
    expect(monitorHref('released', { month: '2026-11', posted: 'any' })).toBe(
      '/law-firm-monitor?list=released&month=2026-11&posted=any'
    );
    expect(monitorLabel('released', 'Vividius', t, monthLabel('2026-11'))).toBe(
      'Released to Vividius in November 2026'
    );
  });
});

describe('words', () => {
  it('has a text for every figure of the server, and no other', () => {
    expect(Object.keys(METRICS).sort()).toEqual(
      Object.values(SECTION_METRICS).flat().sort()
    );
    expect(metricLabel('open_office', 'gpr')).toBe('With DRV');
    expect(metricLabel('open_office', 'company_pension')).not.toContain('DRV');
  });

  it('says which time a list is about', () => {
    expect(periodText('orders', '2026-11')).toBe('November 2026');
    expect(periodText('open_atlaes', '2026-11')).toContain('Open now');
    expect(periodText('drv_90', '2026-11')).toContain('12 months');
  });

  it('names the filing months', () => {
    const label = (key: any, from: string, to: string | null) =>
      bucketLabel({ key, from, to });
    expect(label('m1', '2027-01', '2027-01')).toBe('January 2027');
    expect(label('m4', '2027-04', '2027-06')).toBe('April–June 2027');
    expect(label('m4', '2027-11', '2028-01')).toBe(
      'November 2027–January 2028'
    );
    expect(label('later', '2027-07', null)).toBe('July 2027 or later');
  });

  it('shows both numbers with a percentage, and none without a base', () => {
    expect(shareText(5, 8)).toBe('62.5% (5 of 8)');
    expect(shareText(0, 0)).toBe('No cases old enough');
    expect(eurText(1139252)).toBe('€11,392.52');
    expect(observedText(now.toISOString())).toBe('29 Dec 2026, 15:00 (Berlin)');
    expect(dayText('2026-12-29')).toBe('29 Dec 2026');
    expect(dayText('2026-12-29T23:30:00Z')).toBe('30 Dec 2026');
    expect(dayText(null)).toBe('—');
  });
});

it('gives the blocks the month in their own words', () => {
  expect(dayOfMonth('2026-12', now)).toBeUndefined();
  expect(dayOfMonth('2026-11', now)).toBe('2026-11-30');
  expect(dayOfMonth('2026-02', now)).toBe('2026-02-28');
  expect(yearUpTo('2026-12')).toEqual({ from: '2026-01', to: '2026-12' });
  expect(yearUpTo('2026-11')).toEqual({ from: '2025-12', to: '2026-11' });
});

it('shows a block when it is filled, for its service and permission', () => {
  const block = {
    key: 'x',
    place: 'leads' as const,
    capability: 'finance.view',
    services: ['gpr' as const],
    component: () => null,
  };
  const yes = () => true;
  expect(blocksAt([block], 'leads', 'gpr', yes)).toHaveLength(1);
  expect(blocksAt([block], 'drv', 'gpr', yes)).toEqual([]);
  expect(blocksAt([block], 'leads', 'company_pension', yes)).toEqual([]);
  expect(blocksAt([block], 'leads', 'gpr', () => false)).toEqual([]);
  expect(
    blocksAt([{ ...block, component: null }], 'leads', 'gpr', yes)
  ).toEqual([]);
});
