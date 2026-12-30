import type { Metadata } from 'next';
import { CaseList } from '@/components/portal-cases/CaseList';

export const metadata: Metadata = { title: 'Postausgang · Kanzleiportal' };

export default function PortalCasesPage() {
  return <CaseList />;
}
