'use client';

import { Suspense } from 'react';
import { BankDetails } from '@/components/account/payout/BankDetails';
import {
  PayoutStateView,
  releaseTitle,
} from '@/components/account/payout/PayoutFrame';
import { useReleaseView } from '@/components/account/payout/usePayout';

function Screen() {
  const view = useReleaseView('/account/payout/release/bank');
  if (view.state !== 'ready')
    return <PayoutStateView view={view} title={releaseTitle(3)} />;
  return <BankDetails data={view.data} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}
