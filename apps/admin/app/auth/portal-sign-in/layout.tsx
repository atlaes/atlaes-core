import type { ReactNode } from 'react';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Anmelden');

export default function PortalSignInLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
