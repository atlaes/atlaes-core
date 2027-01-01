'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Banknote,
  Building2,
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  Factory,
  FileClock,
  FileText,
  Gift,
  HeartHandshake,
  Home,
  Hourglass,
  Inbox,
  LogOut,
  Menu,
  Phone,
  Send,
  Settings,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useAuth, useCan } from '@/contexts/AuthContext';
import {
  SERVICES,
  isActive,
  menuFor,
  serviceOf,
  type MenuBadge,
  type MenuEntry,
} from '@/lib/admin-menu';
import { getLetterCount } from '@/lib/letters-api';
import {
  PAYOUT_ATTENTION_KEY,
  getPayoutAttention,
} from '@/lib/payouts-overview-api';
import { FUNDS_COUNT_KEY, getFundsCount } from '@/lib/funds-received-api';

const ICONS: Record<string, LucideIcon> = {
  home: Home,
  claims: FileText,
  'follow-ups': CalendarClock,
  'drv-calls': Phone,
  letters: Inbox,
  payments: Banknote,
  payouts: Send,
  'outstanding-documents': FileClock,
  'eligibility-leads': ClipboardCheck,
  'additional-services': HeartHandshake,
  partners: Users,
  'friend-referrals': Gift,
  employers: Factory,
  'pension-offices': Building2,
  'privacy-requests': ShieldCheck,
  'inactive-orders': Hourglass,
  settings: Settings,
};

/** What waits for a decision, for the three entries that say so. */
function useBadges(casework: boolean): Record<MenuBadge, number | undefined> {
  // Counters of pages the role cannot open are not requested.
  const options = { enabled: casework, refetchInterval: 60_000 };
  const letters = useQuery({
    queryKey: ['admin-letter-count'],
    queryFn: getLetterCount,
    ...options,
  });
  const funds = useQuery({
    queryKey: FUNDS_COUNT_KEY,
    queryFn: getFundsCount,
    ...options,
  });
  const payouts = useQuery({
    queryKey: PAYOUT_ATTENTION_KEY,
    queryFn: getPayoutAttention,
    ...options,
  });
  return {
    letters: letters.data,
    funds: funds.data,
    payouts: payouts.data,
  };
}

/** ATLAES with the active service; the others are a click away. */
function ServiceHeader({
  pathname,
  can,
}: {
  pathname: string;
  can: (capability: string) => boolean;
}) {
  const box = useRef<HTMLDetailsElement>(null);
  const active = serviceOf(pathname);
  const services = SERVICES.map((s) => ({
    ...s,
    entries: s.entries.filter((e) => can(e.needs)),
  })).filter((s) => s.key === 'gpr' || s.entries.length > 0);
  const close = () => box.current?.removeAttribute('open');
  useEffect(close, [pathname]);
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, []);
  return (
    <div>
      <Link
        href="/home"
        className="block text-sm font-semibold text-brand-dark"
      >
        ATLAES
      </Link>
      {services.length === 1 ? (
        <span className="block text-xs text-gray-500">{active.label}</span>
      ) : (
        <details ref={box} className="relative">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-gray-500 hover:text-gray-900">
            {active.label}
            <ChevronDown className="h-3 w-3" />
          </summary>
          <div className="absolute left-0 z-20 mt-1 w-52 rounded-md border border-gray-200 bg-white py-1 shadow-lg">
            {services.map((s) =>
              s.key === 'gpr' ? (
                <Link
                  key={s.key}
                  href="/home"
                  onClick={close}
                  className="block px-3 py-1.5 text-sm text-gray-900 hover:bg-gray-50"
                >
                  {s.label}
                </Link>
              ) : (
                <div
                  key={s.key}
                  className="mt-1 border-t border-gray-100 px-3 pt-1.5"
                >
                  <p className="text-xs text-gray-500">{s.label}</p>
                  {s.entries.map((e) => (
                    <Link
                      key={e.key}
                      href={e.href}
                      onClick={close}
                      className="block py-1.5 text-sm text-gray-900 hover:underline"
                    >
                      {e.label}
                    </Link>
                  ))}
                </div>
              )
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function EntryRow({
  entry,
  pathname,
  count,
  onOpen,
}: {
  entry: MenuEntry;
  pathname: string;
  count: number | undefined;
  onOpen: () => void;
}) {
  const active = isActive(entry, pathname);
  const Icon = ICONS[entry.key];
  return (
    <div
      className={`flex items-center rounded-md pr-2.5 text-sm ${
        active
          ? 'bg-brand-light font-medium text-brand-dark'
          : 'text-gray-700 hover:bg-gray-50'
      }`}
    >
      <Link
        href={entry.href}
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-2.5"
      >
        {Icon && <Icon className="h-4 w-4 flex-none" />}
        {entry.label}
      </Link>
      {!!count && (
        <Link
          href={entry.badgeHref ?? entry.href}
          onClick={onOpen}
          aria-label={`${entry.label}: ${count} waiting`}
          className="rounded-full bg-gray-100 px-1.5 text-xs tabular-nums text-gray-600 hover:bg-gray-200"
        >
          {count}
        </Link>
      )}
    </div>
  );
}

/**
 * The frame of the ops side: header with the service, the menu of the role
 * (lib/admin-menu.ts) and the page.
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const can = useCan();
  const badges = useBadges(can('cases.work'));
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  const nav = (
    <nav aria-label="Main" className="space-y-4">
      {menuFor(can, user?.staffRole).map((g) => (
        <div key={g.label}>
          <p className="mb-1 px-2.5 text-xs text-gray-400">{g.label}</p>
          <div className="space-y-0.5">
            {g.entries.map((e) => (
              <EntryRow
                key={e.key}
                entry={e}
                pathname={pathname}
                count={e.badge && badges[e.badge]}
                onOpen={() => setOpen(false)}
              />
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
  const account = (
    <>
      <p className="truncate text-xs text-gray-500" title={user?.email}>
        {user?.email}
      </p>
      <button
        type="button"
        onClick={logout}
        className="mt-1 flex items-center gap-1 text-xs text-gray-600 hover:text-gray-900"
      >
        <LogOut className="h-3.5 w-3.5" />
        Sign out
      </button>
    </>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-56 flex-none flex-col border-r border-gray-200 bg-white md:flex">
        <div className="border-b border-gray-200 px-4 py-4">
          <ServiceHeader pathname={pathname} can={can} />
        </div>
        <div className="flex-1 px-2 py-3">{nav}</div>
        <div className="border-t border-gray-200 px-4 py-3">{account}</div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Phone header */}
        <header className="border-b border-gray-200 bg-white px-4 py-2 md:hidden">
          <div className="flex items-center justify-between gap-4">
            <ServiceHeader pathname={pathname} can={can} />
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex items-center gap-1 rounded-md px-2 py-2 text-sm text-gray-700"
            >
              <Menu className="h-4 w-4" />
              Menu
            </button>
          </div>
          {open && (
            <div className="space-y-4 border-t border-gray-100 py-3">
              {nav}
              <div className="px-2.5">{account}</div>
            </div>
          )}
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
