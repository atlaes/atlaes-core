import { PayoutQueue } from '@/components/portal-payouts/PayoutQueue';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Überweisungen');

export default function PortalPayoutsPage() {
  return <PayoutQueue />;
}
