import { StatementUpload } from '@/components/portal-payouts/StatementUpload';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Kontoeingänge');

export default function PortalStatementsPage() {
  return <StatementUpload />;
}
