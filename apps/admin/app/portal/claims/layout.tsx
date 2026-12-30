import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Mandat · Kanzleiportal' };

export default function PortalClaimsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
