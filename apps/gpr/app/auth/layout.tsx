import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { STEP_PAGE_ROBOTS } from '@/lib/page-robots';
import { PAGE_TITLES } from '@/lib/page-titles';

export const metadata: Metadata = {
  title: PAGE_TITLES.signIn,
  robots: STEP_PAGE_ROBOTS,
};

export default function AuthLayout({ children }: { children: ReactNode }) {
  return children;
}
