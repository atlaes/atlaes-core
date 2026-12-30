'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  FileClock,
  FileText,
  Scale,
  LogOut,
  ExternalLink,
  Home,
  Settings,
  Inbox,
  Newspaper,
  Building2,
  ClipboardCheck,
  Banknote,
  CalendarClock,
  Users,
  Send,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useAuth, useCan } from '@/contexts/AuthContext';
import { getStats } from '@/lib/admin-api';
import { getLetterCount } from '@/lib/letters-api';
import {
  getUnmatchedPayments,
  UNMATCHED_PAYMENTS_KEY,
} from '@/lib/reconciliation-api';
import { FOLLOW_UP_COUNTS_KEY, getFollowUpCounts } from '@/lib/follow-ups-api';
import {
  OUTSTANDING_COUNT_KEY,
  getOutstandingRefundCount,
} from '@/lib/refund-documents-api';

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  count: number | undefined;
  active: boolean;
}

/** Pages with their own capability; every other one is case work. */
const NEEDS: Record<string, string> = {
  '/home': 'calls.work',
  '/follow-ups': 'calls.work',
  '/partners': 'partners.manage',
  '/law-firms': 'law_firm_members.manage',
  '/privacy-requests': 'privacy.manage',
  '/settings': 'settings.edit',
};

/**
 * Persistent left rail for the ops side. Queues carry their count; the
 * portal link only shows for admins who hold a firm membership (checked by
 * the portal itself, so here it is a plain link).
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const can = useCan();
  // Counters of pages the role cannot open are not requested.
  const casework = can('cases.work');
  const stats = useQuery({
    queryKey: ['admin-stats'],
    queryFn: getStats,
    enabled: casework,
  });
  const letters = useQuery({
    queryKey: ['admin-letter-count'],
    queryFn: getLetterCount,
    enabled: casework,
    refetchInterval: 60_000,
  });
  const payments = useQuery({
    queryKey: UNMATCHED_PAYMENTS_KEY,
    queryFn: getUnmatchedPayments,
    enabled: casework,
    refetchInterval: 60_000,
  });
  const followUps = useQuery({
    queryKey: FOLLOW_UP_COUNTS_KEY,
    queryFn: getFollowUpCounts,
    refetchInterval: 60_000,
  });
  const outstanding = useQuery({
    queryKey: OUTSTANDING_COUNT_KEY,
    queryFn: getOutstandingRefundCount,
    enabled: casework,
    refetchInterval: 60_000,
  });
  const followUpsDue = followUps.data
    ? followUps.data.office + (followUps.data.client ?? 0)
    : 0;

  const pages: NavItem[] = [
    {
      href: '/home',
      label: 'Home',
      icon: Home,
      count: undefined,
      active: pathname.startsWith('/home'),
    },
    {
      href: '/claims',
      label: 'Claims',
      icon: FileText,
      count: stats.data?.submitted,
      active: pathname.startsWith('/claims'),
    },
    {
      href: '/follow-ups',
      label: 'Follow-ups',
      icon: CalendarClock,
      count: followUpsDue || undefined,
      active: pathname.startsWith('/follow-ups'),
    },
    {
      href: '/letters',
      label: 'DRV letters',
      icon: Inbox,
      count: letters.data,
      active: pathname.startsWith('/letters'),
    },
    {
      href: '/payouts',
      label: 'Payouts',
      icon: Send,
      count: undefined,
      active: pathname.startsWith('/payouts'),
    },
    {
      href: '/payments',
      label: 'Unmatched payments',
      icon: Banknote,
      count: payments.data?.length || undefined,
      active: pathname.startsWith('/payments'),
    },
    {
      href: '/outstanding-documents',
      label: 'Outstanding documents',
      icon: FileClock,
      count: outstanding.data || undefined,
      active: pathname.startsWith('/outstanding-documents'),
    },
    {
      href: '/eligibility-leads',
      label: 'Eligibility leads',
      icon: ClipboardCheck,
      count: undefined,
      active: pathname.startsWith('/eligibility-leads'),
    },
    {
      href: '/partners',
      label: 'Partners',
      icon: Users,
      count: undefined,
      active: pathname.startsWith('/partners'),
    },
    {
      href: '/law-firms',
      label: 'Law firms',
      icon: Scale,
      count: stats.data?.lawFirm,
      active: pathname.startsWith('/law-firms'),
    },
    {
      href: '/providers',
      label: 'bAV providers',
      icon: Building2,
      count: undefined,
      active: pathname.startsWith('/providers'),
    },
    {
      href: '/blog',
      label: 'Blog',
      icon: Newspaper,
      count: undefined,
      active: pathname.startsWith('/blog'),
    },
    {
      href: '/privacy-requests',
      label: 'Privacy requests',
      icon: ShieldCheck,
      count: undefined,
      active: pathname.startsWith('/privacy-requests'),
    },
    {
      href: '/settings',
      label: 'Settings',
      icon: Settings,
      count: undefined,
      active: pathname.startsWith('/settings'),
    },
  ];
  const items = pages.filter((it) => can(NEEDS[it.href] ?? 'cases.work'));

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-56 flex-none flex-col border-r border-gray-200 bg-white md:flex">
        <div className="border-b border-gray-200 px-4 py-4">
          <Link href="/home" className="block">
            <span className="block text-sm font-semibold text-brand-dark">
              CompanyPension
            </span>
            <span className="block text-xs text-gray-500">Operations</span>
          </Link>
        </div>
        <nav className="flex-1 space-y-0.5 px-2 py-3">
          {items.map((it) => (
            <Link
              key={it.href}
              href={it.href}
              className={`flex items-center justify-between rounded-md px-2.5 py-2 text-sm ${
                it.active
                  ? 'bg-brand-light font-medium text-brand-dark'
                  : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              <span className="flex items-center gap-2">
                <it.icon className="h-4 w-4" />
                {it.label}
              </span>
              {typeof it.count === 'number' && it.count > 0 && (
                <span className="rounded-full bg-gray-100 px-1.5 text-xs tabular-nums text-gray-600">
                  {it.count}
                </span>
              )}
            </Link>
          ))}
          {casework && (
            <Link
              href="/portal"
              className="mt-2 flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-gray-700 hover:bg-gray-50"
            >
              <ExternalLink className="h-4 w-4" />
              Partner portal
            </Link>
          )}
        </nav>
        <div className="border-t border-gray-200 px-4 py-3">
          <p className="truncate text-xs text-gray-500" title={user?.email}>
            {user?.email}
          </p>
          <button
            onClick={logout}
            className="mt-1 flex items-center gap-1 text-xs text-gray-600 hover:text-gray-900"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Phone header */}
        <header className="flex items-center justify-between gap-4 border-b border-gray-200 bg-white px-4 py-2 md:hidden">
          <span className="flex-none text-sm font-semibold text-brand-dark">
            CompanyPension
          </span>
          {/* Scrolls on its own rather than widening the page. */}
          <nav className="flex min-w-0 gap-3 overflow-x-auto whitespace-nowrap text-sm">
            {items.map((it) => (
              <Link key={it.href} href={it.href} className="text-gray-700">
                {it.label}
                {it.count ? ` (${it.count})` : ''}
              </Link>
            ))}
            {casework && (
              <Link href="/portal" className="text-gray-700">
                Portal
              </Link>
            )}
            <button onClick={logout} className="text-gray-500">
              Sign out
            </button>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
