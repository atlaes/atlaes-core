'use client';

import { Suspense } from 'react';
import { AddReportDocuments } from '@/components/account/payout/AddReportDocuments';
import { ACK_COPY } from '@/components/account/payout/copy';
import { PayoutStateView } from '@/components/account/payout/PayoutFrame';
import { usePayoutView } from '@/components/account/payout/usePayout';

function Screen() {
  const view = usePayoutView('/account/payout/documents');
  if (view.state !== 'ready')
    return <PayoutStateView view={view} title={ACK_COPY.add} />;
  return <AddReportDocuments data={view.data} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}
