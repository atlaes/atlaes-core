import type { ReactNode } from 'react';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Mandat');

export default function PortalClaimsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
