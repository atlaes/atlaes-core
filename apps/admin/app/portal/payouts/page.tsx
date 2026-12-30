import type { Metadata } from 'next';
import { PayoutQueue } from '@/components/portal-payouts/PayoutQueue';

export const metadata: Metadata = { title: 'Überweisungen · Kanzleiportal' };

export default function PortalPayoutsPage() {
  return <PayoutQueue />;
}
