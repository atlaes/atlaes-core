'use client';

import { useQuery } from '@tanstack/react-query';
import {
  chargeKey,
  getDeregistrationCharge,
} from '@/lib/deregistration-surcharge-api';
import {
  chargeNotice,
  type DeregistrationCharge,
} from '@/lib/deregistration-charge-rules';

export const useDeregistrationCharge = (claimId: string) =>
  useQuery({
    queryKey: chargeKey(claimId),
    queryFn: () => getDeregistrationCharge(claimId),
  });

/** Says so when the client's paid deregistration has no charge. */
export function DeregistrationChargeNotice({
  charge,
}: {
  charge: DeregistrationCharge | undefined;
}) {
  const notice = chargeNotice(charge);
  if (!notice) return null;
  return (
    <p
      role="status"
      className={`rounded-md px-3 py-2 text-sm ${
        notice.tone === 'warn'
          ? 'bg-amber-50 text-amber-900'
          : 'bg-gray-50 text-gray-700'
      }`}
    >
      {notice.text}
    </p>
  );
}
