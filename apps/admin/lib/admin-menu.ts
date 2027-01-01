/**
 * The menu of the admin per role (handover v1.2 ch. 01). Tested in
 * packages/functions/src/utils/admin-menu.test.ts, so import types only.
 *
 * An entry is added here when its page exists. The places of the pages that
 * are still to be built are marked "To add".
 */

export type MenuRole = 'manager' | 'case_manager' | 'caller';
export type MenuBadge = 'letters' | 'funds' | 'payouts';

export interface MenuEntry {
  key: string;
  label: string;
  href: string;
  /** Without this capability the entry is not shown. */
  needs: string;
  /** Only for these roles; everyone with the capability when missing. */
  roles?: MenuRole[];
  /** Other pages that belong to this entry. */
  also?: string[];
  badge?: MenuBadge;
  /** Where the badge goes when the page itself shows more than it counts. */
  badgeHref?: string;
}

export interface MenuGroup {
  label: string;
  entries: MenuEntry[];
}

const GPR: MenuGroup[] = [
  {
    label: 'Start',
    entries: [
      {
        key: 'home',
        label: 'Home',
        href: '/home',
        needs: 'calls.work',
        also: ['/law-firm-monitor', '/management-records'],
      },
    ],
  },
  {
    label: 'Casework',
    entries: [
      { key: 'claims', label: 'Claims', href: '/claims', needs: 'cases.work' },
      {
        key: 'follow-ups',
        label: 'Follow-ups',
        href: '/follow-ups',
        needs: 'cases.work',
        // Opened from the pension office list and from a claim.
        also: ['/calls'],
      },
      {
        key: 'drv-calls',
        label: 'DRV calls',
        href: '/calls',
        needs: 'calls.work',
        roles: ['caller'],
      },
      {
        key: 'letters',
        label: 'DRV letters',
        href: '/letters',
        needs: 'cases.work',
        badge: 'letters',
      },
    ],
  },
  {
    label: 'Payments',
    entries: [
      {
        key: 'payments',
        label: 'Funds received',
        href: '/payments',
        needs: 'cases.work',
        badge: 'funds',
      },
      {
        key: 'payouts',
        label: 'Payouts',
        href: '/payouts',
        needs: 'cases.work',
        badge: 'payouts',
        badgeHref: '/payouts?focus=attention',
      },
      // The list is under Claims (/claims/missing-documents). This entry goes
      // when the views of Claims are built.
      {
        key: 'outstanding-documents',
        label: 'Outstanding documents',
        href: '/outstanding-documents',
        needs: 'cases.work',
      },
    ],
  },
  {
    label: 'Leads & services',
    entries: [
      {
        key: 'eligibility-leads',
        label: 'Eligibility leads',
        href: '/eligibility-leads',
        needs: 'cases.work',
      },
      {
        key: 'additional-services',
        label: 'Additional services',
        href: '/additional-services',
        needs: 'cases.work',
      },
      {
        key: 'partners',
        label: 'Partners',
        href: '/partners',
        needs: 'partners.manage',
      },
      {
        key: 'friend-referrals',
        label: 'Friend referrals',
        href: '/friend-referrals',
        needs: 'friend_rewards.decide',
      },
    ],
  },
  {
    label: 'Directory',
    entries: [
      // Managers reach the directories from the Settings.
      {
        key: 'employers',
        label: 'Employers',
        href: '/employers',
        needs: 'employers.edit',
        roles: ['case_manager'],
      },
      {
        key: 'pension-offices',
        label: 'Pension offices',
        href: '/pension-offices',
        needs: 'offices.edit',
        roles: ['caller'],
      },
    ],
  },
  {
    label: 'Administration',
    entries: [
      {
        key: 'privacy-requests',
        label: 'Privacy requests',
        href: '/privacy-requests',
        needs: 'privacy.manage',
      },
      {
        key: 'inactive-orders',
        label: 'Inactive orders',
        href: '/inactive-orders',
        needs: 'inactive_orders.decide',
      },
      {
        key: 'settings',
        label: 'Settings',
        href: '/settings',
        needs: 'settings.edit',
        also: ['/law-firms', '/employers', '/after-update'],
      },
    ],
  },
];

/** What the header switches between; GPR has the menu, the others a list. */
export const SERVICES: { key: string; label: string; entries: MenuEntry[] }[] =
  [
    { key: 'gpr', label: 'Germany Pension Refund', entries: [] },
    {
      key: 'companypension',
      label: 'CompanyPension',
      entries: [
        {
          key: 'providers',
          label: 'bAV providers',
          href: '/providers',
          needs: 'cases.work',
        },
      ],
    },
    {
      key: 'content',
      label: 'Content',
      entries: [
        { key: 'blog', label: 'Blog', href: '/blog', needs: 'cases.work' },
      ],
    },
  ];

const under = (path: string, href: string) =>
  path === href || path.startsWith(`${href}/`);

/** The groups with at least one entry for this person. */
export function menuFor(
  can: (capability: string) => boolean,
  role?: string
): MenuGroup[] {
  // The server always sends the role; without it the capabilities tell.
  const as = role ?? (can('cases.work') ? 'manager' : 'caller');
  return GPR.map((g) => ({
    ...g,
    entries: g.entries.filter(
      (e) => can(e.needs) && (!e.roles || (e.roles as string[]).includes(as))
    ),
  })).filter((g) => g.entries.length > 0);
}

export const isActive = (entry: MenuEntry, path: string): boolean =>
  [entry.href, ...(entry.also ?? [])].some((href) => under(path, href));

/** The service of a page. */
export const serviceOf = (path: string) =>
  SERVICES.find((s) => s.entries.some((e) => isActive(e, path))) ?? SERVICES[0];

/** Pages the caller may open; the list of calls by date has no entry. */
export const isCallerPage = (path: string): boolean =>
  under(path, '/follow-ups') ||
  menuFor((c) => c === 'calls.work' || c === 'offices.edit', 'caller').some(
    // Not `also`: those pages have rules of their own.
    (g) => g.entries.some((e) => under(path, e.href))
  );
