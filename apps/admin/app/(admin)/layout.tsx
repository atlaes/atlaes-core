'use client';

import { Suspense, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { homeForRole, useAuth, useCan } from '@/contexts/AuthContext';
import { isCallerPage } from '@/lib/admin-menu';
import { AccountNumberNotice } from '@/components/AccountNumberNotice';
import { AdminShell } from '@/components/AdminShell';
import { QueueBar } from '@/components/home/QueueBar';
import { EmptyState, LinkButton, Spinner } from '@/components/ui';

/**
 * Ops side: admins only. Firm users are sent to their portal. A caller has
 * My Work and the follow-up calls; the other pages are not open to that
 * role.
 */
export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const isAdmin = user?.role === 'admin';
  const callsOnly = !useCan()('cases.work');
  const forCaller = isCallerPage(pathname);

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) router.replace('/');
    else if (!isAdmin) router.replace(homeForRole(user?.role));
  }, [isLoading, isAuthenticated, isAdmin, user?.role, router]);

  if (isLoading || !isAdmin) return <Spinner full />;
  return (
    <AdminShell>
      <Suspense fallback={null}>
        <QueueBar />
      </Suspense>
      <AccountNumberNotice />
      {callsOnly && !forCaller ? (
        <div className="text-center">
          <EmptyState
            title="This page is not available for your role yet"
            hint="Your work is under Home and DRV calls."
          />
          <LinkButton href="/calls">Open DRV calls</LinkButton>
        </div>
      ) : (
        children
      )}
    </AdminShell>
  );
}
