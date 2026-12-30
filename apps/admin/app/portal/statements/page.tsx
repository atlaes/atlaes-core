import type { Metadata } from 'next';
import { StatementUpload } from '@/components/portal-payouts/StatementUpload';

export const metadata: Metadata = { title: 'Kontoeingänge · Kanzleiportal' };

export default function PortalStatementsPage() {
  return <StatementUpload />;
}
