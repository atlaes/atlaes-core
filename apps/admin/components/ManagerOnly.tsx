'use client';

import type { ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useCan } from '@/contexts/AuthContext';
import { EmptyState, PageHeader } from '@/components/ui';

/**
 * Forms and buttons the signed-in role may not use: the plain sentence in
 * their place. The server refuses the action either way.
 */
export function ManagerOnly({
  capability,
  text = 'Only a manager can do this.',
  children,
}: {
  capability: string;
  text?: string;
  children: ReactNode;
}) {
  const can = useCan();
  if (can(capability)) return <>{children}</>;
  return (
    <p className="flex items-start gap-1.5 text-xs font-medium text-gray-700">
      <ShieldAlert className="h-4 w-4 flex-none text-gray-400" />
      {text}
    </p>
  );
}

/** The same for a whole page: nothing on it is requested from the server. */
export function ManagerOnlyPage({
  capability,
  title,
  message,
  children,
}: {
  capability: string;
  title: string;
  message: string;
  children: ReactNode;
}) {
  const can = useCan();
  if (can(capability)) return <>{children}</>;
  return (
    <div>
      <PageHeader title={title} />
      <div className="border-t border-gray-200">
        <EmptyState
          icon={<ShieldAlert className="h-8 w-8" />}
          title={message}
          hint="Please ask a manager."
        />
      </div>
    </div>
  );
}
