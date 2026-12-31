'use client';

import { useQuery } from '@tanstack/react-query';
import { getUninvitedOrders } from '@/lib/identity-window-api';
import { uninvitedText } from '@/lib/identity-window-rules';
import { ErrorText } from '@/components/ui';

/** Home and Settings: GPR orders left without the invitation e-mail. */
export function UninvitedOrdersNote() {
  const query = useQuery({
    queryKey: ['uninvited-orders'],
    queryFn: getUninvitedOrders,
  });
  if (query.isError)
    return (
      <ErrorText
        error={query.error}
        fallback="Could not count the clients without an invitation"
      />
    );
  const text = query.data && uninvitedText(query.data);
  return text ? (
    <p className="mt-2 text-sm font-medium text-gray-900">{text}</p>
  ) : null;
}
