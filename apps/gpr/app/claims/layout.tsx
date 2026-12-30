import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PAGE_TITLES } from '@/lib/page-titles';
import '../claims.css';

export const metadata: Metadata = { title: PAGE_TITLES.claims };

export default function ClaimsLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
