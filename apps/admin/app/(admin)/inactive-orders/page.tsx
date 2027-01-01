'use client';

import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  INACTIVE_ORDERS_KEY,
  getInactiveOrders,
} from '@/lib/inactive-orders-api';
import { InactiveOrderItem } from '@/components/InactiveOrderItem';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  formatDate,
} from '@/components/ui';

export default function InactiveOrdersPage() {
  return (
    <ManagerOnlyPage
      capability="inactive_orders.decide"
      title="Inactive orders"
      message="Only managers can open the inactive orders"
    >
      <Content />
    </ManagerOnlyPage>
  );
}

function Content() {
  // From a task: that order first.
  const claimId = useSearchParams().get('claim');
  const list = useQuery({
    queryKey: INACTIVE_ORDERS_KEY,
    queryFn: getInactiveOrders,
  });
  const d = list.data;
  const orders = d && [
    ...d.orders.filter((o) => o.claimId === claimId),
    ...d.orders.filter((o) => o.claimId !== claimId),
  ];
  return (
    <div>
      <PageHeader
        title="Inactive orders"
        subtitle={`GPR orders where the client owes something and has not answered for ${d?.months ?? 24} months. Holds, pauses and waiting for eligibility are not counted.`}
      />
      {!d || !orders ? (
        list.isError ? (
          <ErrorText error={list.error} fallback="Could not load the orders" />
        ) : (
          <Spinner full />
        )
      ) : (
        <div className="space-y-4">
          <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            A decision here is only recorded. It ends no order, changes no claim
            and writes to nobody. An order may only be ended where the terms
            allow it.{' '}
            {d.startsOn
              ? `Reviews open by themselves from ${formatDate(d.startsOn)}.`
              : 'Reviews do not open by themselves until a start date is set in the Settings.'}
          </p>
          {d.unreadable.length > 0 && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">
              Could not be checked: {d.unreadable.join(', ')}
            </p>
          )}
          {claimId && !orders.some((o) => o.claimId === claimId) && (
            <p className="text-sm text-gray-600">
              The order of this task is not inactive any more.
            </p>
          )}
          {orders.length ? (
            orders.map((o) => (
              <InactiveOrderItem
                key={`${o.claimId}-${o.review?.version ?? 0}`}
                order={o}
                startsOn={d.startsOn}
                deciding={o.claimId === claimId && o.state === 'open'}
              />
            ))
          ) : (
            <EmptyState title="No inactive orders" />
          )}
        </div>
      )}
    </div>
  );
}
