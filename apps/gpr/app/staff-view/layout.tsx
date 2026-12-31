import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Staff view',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function StaffViewLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
