'use client';

import { AccountStateView } from '@/components/account/AccountStates';
import { FriendReferralCard } from '@/components/account/FriendReferralCard';
import { HomePanel } from '@/components/account/HomePanel';
import { Column } from '@/components/account/primitives';
import { useAccountView } from '@/components/account/useAccountView';
import { FriendCodeForm } from '@/components/claims/FriendCodeForm';

export default function AccountHomePage() {
  const view = useAccountView('/account');
  if (view.state !== 'ready') return <AccountStateView view={view} />;
  return (
    <>
      <HomePanel data={view.data} />
      <Column>
        <FriendCodeForm mayAdd={false} />
      </Column>
      <FriendReferralCard />
    </>
  );
}
