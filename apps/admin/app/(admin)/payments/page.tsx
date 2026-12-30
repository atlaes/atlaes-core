'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { FUNDS_COUNT_KEY, getFundsCount } from '@/lib/funds-received-api';
import { openTab, visibleTabs } from '@/lib/funds-received-rules';
import { AllPaymentsTab } from '@/components/funds-received/AllPaymentsTab';
import { AttentionTab } from '@/components/funds-received/AttentionTab';
import { OldProcessTab } from '@/components/funds-received/OldProcessTab';
import { SmallRefundsTab } from '@/components/funds-received/SmallRefundsTab';
import { StatementsTab } from '@/components/funds-received/StatementsTab';
import { StatementWarning } from '@/components/funds-received/StatementWarning';
import { OutsidePayments } from '@/components/OutsidePayments';
import { PageHeader } from '@/components/ui';

/**
 * Funds received: what came in on the law firm's escrow account. The tab is
 * in the address, so links and the way back lead to the same list.
 */
export default function FundsReceivedPage() {
  const can = useCan();
  const params = useSearchParams();
  const tab = openTab(params.get('tab'), can);
  const statement = params.get('statement');
  const count = useQuery({ queryKey: FUNDS_COUNT_KEY, queryFn: getFundsCount });
  return (
    <div>
      <PageHeader
        title="Funds received"
        subtitle="Refunds on the escrow account, from the bank statements of the law firm."
      />
      <StatementWarning />
      <nav
        className="mb-5 flex gap-1 overflow-x-auto border-b border-gray-200"
        aria-label="Funds received"
      >
        {visibleTabs(can).map((t) => (
          <Link
            key={t.key}
            href={`/payments?tab=${t.key}`}
            aria-current={tab === t.key ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
              tab === t.key
                ? 'border-brand-dark font-medium text-brand-dark'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            {t.label}
            {t.key === 'attention' && count.data ? ` (${count.data})` : ''}
          </Link>
        ))}
      </nav>
      {tab === 'attention' && (
        <>
          <AttentionTab />
          <OutsidePayments />
        </>
      )}
      {tab === 'all' && <AllPaymentsTab />}
      {tab === 'statements' && (
        <StatementsTab key={statement} initial={statement} />
      )}
      {tab === 'small-refunds' && <SmallRefundsTab />}
      {tab === 'old-process' && <OldProcessTab />}
    </div>
  );
}
