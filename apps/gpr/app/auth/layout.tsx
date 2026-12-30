import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PAGE_TITLES } from '@/lib/page-titles';

export const metadata: Metadata = { title: PAGE_TITLES.signIn };

export default function AuthLayout({ children }: { children: ReactNode }) {
  return children;
}
