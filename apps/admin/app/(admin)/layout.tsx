'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { homeForRole, useAuth, useCan } from '@/contexts/AuthContext';
import { AdminShell } from '@/components/AdminShell';
import { EmptyState, LinkButton, Spinner } from '@/components/ui';

/**
 * Ops side: admins only. Firm users are sent to their portal. A caller
 * works on the follow-up calls; the other pages are not open to that role.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const isAdmin = user?.role === 'admin';
  const callsOnly = !useCan()('cases.work');
  const toFollowUps = isAdmin && callsOnly && pathname.startsWith('/home');

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) router.replace('/');
    else if (!isAdmin) router.replace(homeForRole(user?.role));
    else if (toFollowUps) router.replace('/follow-ups');
  }, [isLoading, isAuthenticated, isAdmin, toFollowUps, user?.role, router]);

  if (isLoading || !isAdmin || toFollowUps) return <Spinner full />;
  return (
    <AdminShell>
      {callsOnly && !pathname.startsWith('/follow-ups') ? (
        <div className="text-center">
          <EmptyState
            title="This page is not available for your role yet"
            hint="Your work is under Follow-ups."
          />
          <LinkButton href="/follow-ups">Open Follow-ups</LinkButton>
        </div>
      ) : (
        children
      )}
    </AdminShell>
  );
}
