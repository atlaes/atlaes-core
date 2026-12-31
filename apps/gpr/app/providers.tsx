'use client';

import { StaffViewGate } from '../components/staff-view/StaffViewGate';
import { AuthProvider } from '../contexts/AuthContext';
import { QueryProvider } from '../lib/providers/query-provider';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <AuthProvider>
        <StaffViewGate>{children}</StaffViewGate>
      </AuthProvider>
    </QueryProvider>
  );
}
