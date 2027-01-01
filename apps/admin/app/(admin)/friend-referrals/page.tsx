'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FRIENDS_KEY, getRewards } from '@/lib/friend-referrals-api';
import { cutText, eur } from '@/lib/friend-referral-rules';
import { FriendIntroductions } from '@/components/FriendIntroductions';
import { FriendRewardRow } from '@/components/FriendRewardRow';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import {
  Button,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
} from '@/components/ui';

const TABS = {
  todo: 'Rewards to do',
  all: 'All rewards',
  introductions: 'Introductions',
} as const;
type Tab = keyof typeof TABS;

export default function FriendReferralsPage() {
  return (
    <ManagerOnlyPage
      capability="friend_rewards.decide"
      title="Friend referrals"
      message="Only managers can open the friend referrals"
    >
      <Content />
    </ManagerOnlyPage>
  );
}

function Content() {
  const [tab, setTab] = useState<Tab>('todo');
  return (
    <div>
      <PageHeader
        title="Friend referrals"
        subtitle="Clients who introduced a new client. Nothing is paid from here."
      />
      <div className="mb-5 flex flex-wrap gap-2">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <Button
            key={t}
            size="sm"
            variant={t === tab ? 'primary' : 'secondary'}
            aria-pressed={t === tab}
            onClick={() => setTab(t)}
          >
            {TABS[t]}
          </Button>
        ))}
      </div>
      {tab === 'introductions' ? (
        <FriendIntroductions />
      ) : (
        <Rewards key={tab} filter={tab} />
      )}
    </div>
  );
}

function Rewards({ filter }: { filter: 'todo' | 'all' }) {
  const list = useQuery({
    queryKey: [...FRIENDS_KEY, 'rewards', filter],
    queryFn: () => getRewards(filter),
  });
  if (!list.data)
    return list.isError ? (
      <ErrorText error={list.error} fallback="Could not load the rewards" />
    ) : (
      <Spinner full />
    );
  const { rewards, terms, total } = list.data;
  const cut = cutText(rewards.length, total);
  return (
    <>
      <p className="mb-3 text-sm text-gray-600">
        {eur(terms.amountCents)} for each new client whose completed refund is{' '}
        {eur(terms.minRefundCents)} or more. New rewards appear once a day.
      </p>
      {cut && <p className="mb-3 text-sm text-amber-800">{cut}</p>}
      {rewards.length ? (
        rewards.map((r) => <FriendRewardRow key={r.id} r={r} />)
      ) : (
        <EmptyState
          title={filter === 'todo' ? 'Nothing to do' : 'No rewards yet'}
        />
      )}
    </>
  );
}
