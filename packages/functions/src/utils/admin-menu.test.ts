import { describe, expect, it } from 'vitest';
import { existsSync } from 'fs';
import { join } from 'path';
import {
  SERVICES,
  isActive,
  isCallerPage,
  menuFor,
  serviceOf,
} from '../../../../apps/admin/lib/admin-menu';
import { ROLE_CAPABILITIES, type StaffRole } from './staff-roles';

const menu = (role: StaffRole) =>
  menuFor(
    (c) => (ROLE_CAPABILITIES[role] as readonly string[]).includes(c),
    role
  );
const labels = (role: StaffRole) =>
  menu(role).map((g) => [g.label, ...g.entries.map((e) => e.label)]);

describe('menu per role', () => {
  it('manager', () => {
    expect(labels('manager')).toEqual([
      ['Start', 'Home'],
      ['Casework', 'Claims', 'Follow-ups', 'DRV letters'],
      ['Payments', 'Funds received', 'Payouts'],
      [
        'Leads & services',
        'Eligibility leads',
        'Additional services',
        'Partners',
        'Friend referrals',
      ],
      ['Administration', 'Privacy requests', 'Inactive orders', 'Settings'],
    ]);
  });

  it('case manager: no partners, no settings', () => {
    expect(labels('case_manager')).toEqual([
      ['Start', 'Home'],
      ['Casework', 'Claims', 'Follow-ups', 'DRV letters'],
      ['Payments', 'Funds received', 'Payouts'],
      ['Leads & services', 'Eligibility leads', 'Additional services'],
      ['Directory', 'Employers'],
    ]);
  });

  it('caller: Home, the calls and the pension offices', () => {
    expect(labels('caller')).toEqual([
      ['Start', 'Home'],
      ['Casework', 'DRV calls'],
      ['Directory', 'Pension offices'],
    ]);
    expect(isCallerPage('/home')).toBe(true);
    expect(isCallerPage('/calls')).toBe(true);
    expect(isCallerPage('/pension-offices')).toBe(true);
    expect(isCallerPage('/follow-ups')).toBe(true);
    expect(isCallerPage('/employers')).toBe(false);
    expect(isCallerPage('/claims/x')).toBe(false);
    expect(isCallerPage('/homes')).toBe(false);
  });

  it('has three badges, the payouts one on what needs attention', () => {
    const badges = menu('manager')
      .flatMap((g) => g.entries)
      .filter((e) => e.badge);
    expect(badges.map((e) => [e.badge, e.badgeHref ?? e.href])).toEqual([
      ['letters', '/letters'],
      ['funds', '/payments'],
      ['payouts', '/payouts?focus=attention'],
    ]);
  });

  it('every entry has its page', () => {
    const hrefs = [
      ...menu('manager').flatMap((g) => g.entries),
      ...menu('case_manager').flatMap((g) => g.entries),
      ...menu('caller').flatMap((g) => g.entries),
      ...SERVICES.flatMap((s) => s.entries),
    ].flatMap((e) => [e.href, ...(e.also ?? [])]);
    for (const href of hrefs)
      expect(
        existsSync(
          join(
            __dirname,
            '../../../../apps/admin/app/(admin)',
            href,
            'page.tsx'
          )
        ),
        href
      ).toBe(true);
  });

  it('knows the entry and the service of a page', () => {
    const settings = menu('manager')
      .flatMap((g) => g.entries)
      .find((e) => e.key === 'settings')!;
    expect(isActive(settings, '/law-firms')).toBe(true);
    expect(isActive(settings, '/employers/1')).toBe(true);
    expect(serviceOf('/claims/1').key).toBe('gpr');
    expect(serviceOf('/providers').key).toBe('companypension');
    expect(serviceOf('/blog/x').key).toBe('content');
  });
});

it('the law firm figures belong to Home, but not for the caller', () => {
  const home = menuFor(() => true, 'manager')
    .flatMap((g) => g.entries)
    .find((e) => e.href === '/home')!;
  expect(isActive(home, '/law-firm-monitor')).toBe(true);
  expect(isActive(home, '/management-records')).toBe(true);
  expect(isCallerPage('/home')).toBe(true);
  expect(isCallerPage('/law-firm-monitor')).toBe(false);
  expect(isCallerPage('/management-records')).toBe(false);
});

it('"Outstanding documents" is a list of Claims, not an entry', () => {
  const entries = menuFor(() => true, 'manager').flatMap((g) => g.entries);
  expect(entries.some((e) => e.href === '/outstanding-documents')).toBe(false);
  const claims = entries.find((e) => e.key === 'claims')!;
  expect(isActive(claims, '/claims/missing-documents')).toBe(true);
  expect(isActive(claims, '/outstanding-documents')).toBe(true);
});
