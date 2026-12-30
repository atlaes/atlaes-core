import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AccountShell } from '@/components/account/AccountShell';
import { PAGE_TITLES } from '@/lib/page-titles';

export const metadata: Metadata = { title: PAGE_TITLES.account };

export default function AccountLayout({ children }: { children: ReactNode }) {
  return <AccountShell>{children}</AccountShell>;
}
