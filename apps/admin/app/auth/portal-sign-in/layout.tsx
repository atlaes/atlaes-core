import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Anmelden · Kanzleiportal' };

export default function PortalSignInLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
