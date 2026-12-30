import { CaseList } from '@/components/portal-cases/CaseList';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Postausgang');

export default function PortalCasesPage() {
  return <CaseList />;
}
