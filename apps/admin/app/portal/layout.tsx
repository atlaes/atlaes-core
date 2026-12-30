'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { homeForRole, useAuth } from '@/contexts/AuthContext';
import { getFirmMe, type LawFirmRight } from '@/lib/law-firm-api';
import { NETWORK_BLOCKED, NO_ACCESS } from '@/lib/portal/errors';
import { Spinner } from '@/components/ui';
import { useGermanDocument } from '@/components/portal/use-german-document';

/**
 * Law-firm portal shell (Figma "Law-firm portal & payout", top bar of
 * frames 02–07). Firm users always; admins only when ops added them as a
 * member, which /law-firm/me enforces server-side.
 *
 * Pages own their content width: the case pages use a 960px column, the
 * payout queue runs full width.
 *
 * Each area needs its own right of the signed-in person. The API enforces
 * that; here the areas without the right are left out.
 */
const NAV: {
  href: string;
  label: string;
  right: LawFirmRight;
  match: (p: string) => boolean;
}[] = [
  {
    href: '/portal',
    label: 'Postausgang',
    right: 'filing',
    match: (p) => p === '/portal' || p.startsWith('/portal/claims'),
  },
  {
    href: '/portal/letters',
    label: 'Posteingang',
    right: 'letters',
    match: (p) => p.startsWith('/portal/letters'),
  },
  {
    href: '/portal/payouts',
    label: 'Überweisungen',
    right: 'payouts',
    match: (p) => p.startsWith('/portal/payouts'),
  },
  {
    href: '/portal/statements',
    label: 'Kontoeingänge',
    right: 'statements',
    match: (p) => p.startsWith('/portal/statements'),
  },
];

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  useGermanDocument();
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname() ?? '/portal';
  const allowed = user?.role === 'law_firm' || user?.role === 'admin';

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) {
      // Portal sign-in ends with the 6-digit code; come back here after.
      router.replace(
        `/auth/portal-sign-in?next=${encodeURIComponent(pathname)}`
      );
    } else if (!allowed) router.replace(homeForRole(user?.role));
  }, [isLoading, isAuthenticated, allowed, user?.role, router, pathname]);

  const meQuery = useQuery({
    queryKey: ['firm-me'],
    queryFn: getFirmMe,
    enabled: allowed,
    retry: false,
    // Rights can change during a session.
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
  const rights = meQuery.data?.membership.rights;
  const nav = NAV.filter((item) => rights?.[item.right]);
  const area = NAV.find((item) => item.match(pathname));
  const areaAllowed = !area || !!rights?.[area.right];
  // The portal opens on the released cases; without that right, on the
  // first area the person has.
  const redirectTo =
    rights && !areaAllowed && pathname === '/portal' ? nav[0]?.href : undefined;

  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  if (isLoading || !allowed || meQuery.isLoading) return <Spinner full />;

  const meResponse = (
    meQuery.error as {
      response?: { status?: number; data?: { code?: string } };
    } | null
  )?.response;
  const meErrorCode = meResponse?.data?.code;
  // A failed background refresh (network) keeps the open page; a refusal
  // does not.
  const meRefused =
    meQuery.isError && (!meQuery.data || meResponse?.status === 403);

  if (meRefused && meErrorCode === 'ip_not_allowed') {
    return (
      <div className="min-h-screen bg-white">
        <div className="mx-auto max-w-md px-4 py-16 text-center">
          <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
            {NETWORK_BLOCKED}
          </p>
          <button
            onClick={logout}
            className="mt-4 text-[14px] font-semibold text-[#002691] hover:underline"
          >
            Abmelden
          </button>
        </div>
      </div>
    );
  }

  if (meRefused) {
    return (
      <div className="min-h-screen bg-white">
        <div className="mx-auto max-w-md px-4 py-16 text-center">
          <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
            {user?.role === 'admin'
              ? 'Ihr Admin-Konto gehört zu keiner Partnerkanzlei. Tragen Sie sich im Admin-Bereich unter „Law firms“ ein, um das Portal zu prüfen.'
              : 'Ihr Konto ist keiner Partnerkanzlei zugeordnet. Bitte wenden Sie sich an ATLAES.'}
          </p>
          {user?.role === 'admin' ? (
            <Link
              href="/law-firms"
              className="mt-4 inline-block text-[14px] font-semibold text-[#002691] hover:underline"
            >
              Zu den Partnerkanzleien
            </Link>
          ) : (
            <button
              onClick={logout}
              className="mt-4 text-[14px] font-semibold text-[#002691] hover:underline"
            >
              Abmelden
            </button>
          )}
        </div>
      </div>
    );
  }

  const firmName = meQuery.data?.firm?.name ?? 'Vividius Rechtsanwälte';

  return (
    <div className="min-h-screen bg-white text-[#181818]">
      <header className="border-b border-[#f1f1f1] bg-white">
        <div className="flex min-h-[72px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-10">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
            <Link
              href="/portal"
              className="flex items-center gap-2.5 whitespace-nowrap leading-none"
            >
              <span className="text-[15px] font-extrabold text-[#002691]">
                {firmName}
              </span>
              <span className="text-[15px] text-[#8c8c8c]">·</span>
              <span className="text-[14px] font-semibold text-[#4b4f58]">
                Kanzleiportal
              </span>
            </Link>
            <nav
              aria-label="Hauptnavigation"
              className="flex flex-wrap items-center gap-x-5 gap-y-1"
            >
              {nav.map((item) => {
                const active = item.match(pathname);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`whitespace-nowrap border-b-2 py-1 text-[14px] font-semibold leading-[1.4] ${
                      active
                        ? 'border-[#002691] text-[#002691]'
                        : 'border-transparent text-[#4b4f58] hover:text-[#002691]'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>
          <div className="flex items-center gap-6 text-[14px] font-semibold leading-[1.4]">
            {user?.role === 'admin' && (
              <Link href="/claims" className="text-[#4b4f58] hover:underline">
                Admin
              </Link>
            )}
            <span className="hidden text-[#4b4f58] sm:inline">
              {user?.email}
            </span>
            <button onClick={logout} className="text-[#002691] hover:underline">
              Abmelden
            </button>
          </div>
        </div>
      </header>
      <main>
        {areaAllowed ? (
          children
        ) : redirectTo ? (
          <Spinner full />
        ) : (
          <p className="mx-auto max-w-md px-4 py-16 text-center text-[15px] leading-[1.5] text-[#4b4f58]">
            {NO_ACCESS}
          </p>
        )}
      </main>
    </div>
  );
}
