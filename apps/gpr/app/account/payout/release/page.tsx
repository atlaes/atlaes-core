'use client';

import { Suspense } from 'react';
import { RefundBreakdown } from '@/components/account/payout/RefundBreakdown';
import {
  PayoutStateView,
  releaseTitle,
} from '@/components/account/payout/PayoutFrame';
import { useReleaseView } from '@/components/account/payout/usePayout';

function Screen() {
  const view = useReleaseView('/account/payout/release');
  if (view.state !== 'ready')
    return <PayoutStateView view={view} title={releaseTitle(2)} />;
  return <RefundBreakdown data={view.data} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}
