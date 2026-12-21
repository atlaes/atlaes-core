'use client';

import { Suspense } from 'react';
import { PayoutMethod } from '@/components/account/payout/PayoutMethod';
import {
  PayoutStateView,
  releaseTitle,
} from '@/components/account/payout/PayoutFrame';
import { useReleaseView } from '@/components/account/payout/usePayout';

function Screen() {
  const view = useReleaseView('/account/payout/release/route');
  if (view.state !== 'ready')
    return <PayoutStateView view={view} title={releaseTitle(3)} />;
  return <PayoutMethod data={view.data} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}
