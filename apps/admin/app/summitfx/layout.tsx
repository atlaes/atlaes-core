'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { homeForRole, useAuth } from '@/contexts/AuthContext';
import { getPortalMe } from '@/lib/summitfx-portal-api';
import { paymentSignIn, portalClosed } from '@/lib/summitfx-portal-rules';
import { Button, EmptyState, ErrorText, Spinner } from '@/components/ui';

/** Shell of the payment portal; the server checks every request itself. */
export default function PaymentPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname() ?? '/summitfx';
  const allowed = user?.role === 'payment_operator';

  useEffect(() => {
    document.title = 'Payment portal';
  }, []);
  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) router.replace(paymentSignIn(pathname));
    else if (!allowed) router.replace(homeForRole(user?.role));
  }, [isLoading, isAuthenticated, allowed, user?.role, router, pathname]);

  const me = useQuery({
    queryKey: ['payment-portal-me'],
    queryFn: getPortalMe,
    enabled: allowed,
    retry: false,
    staleTime: 0,
    refetchInterval: 60_000,
  });
  if (isLoading || !allowed || me.isLoading) return <Spinner full />;
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link
            href="/summitfx"
            className="text-sm font-semibold text-brand-dark"
          >
            Germany Pension Refund · Payment portal
          </Link>
          <div className="flex items-center gap-3">
            <span className="hidden text-xs text-gray-500 sm:inline">
              {user?.email}
            </span>
            <Button size="sm" onClick={logout}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {!me.isError ? (
          children
        ) : portalClosed(
            (me.error as { response?: { status?: number } }).response?.status
          ) ? (
          <EmptyState
            title="The payment portal is not available"
            hint="Germany Pension Refund will tell you when it opens."
          />
        ) : (
          <ErrorText error={me.error} fallback="Could not open the portal" />
        )}
      </main>
    </div>
  );
}
