'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FUNDS_KEY, getFundsAttention } from '@/lib/funds-received-api';
import { day, eur, statementState } from '@/lib/funds-received-rules';
import {
  EmptyState,
  ErrorText,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';
import { PaymentCard } from './PaymentCard';

export function AttentionTab() {
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'attention'],
    queryFn: getFundsAttention,
  });
  if (list.isLoading) return <Spinner />;
  if (!list.data)
    return (
      <ErrorText error={list.error} fallback="Could not load the payments" />
    );
  const { lines, statements, differences } = list.data;
  if (!lines.length && !statements.length && !differences.length)
    return (
      <EmptyState
        title="Nothing needs attention"
        hint="Every credit has its case and every statement is processed."
      />
    );
  return (
    <div className="space-y-6">
      {statements.length > 0 && (
        <Section
          title="Bank statements"
          text="Files that are not fully processed."
        >
          {statements.map((s) => {
            const state = statementState(s);
            return (
              <Link
                key={s.id}
                href={`/payments?tab=statements&statement=${s.id}`}
                className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-white px-4 py-3 hover:bg-gray-50 sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-gray-900">
                    {s.fileName}
                  </p>
                  <p className="mt-0.5 break-words text-xs text-gray-600">
                    {s.error ?? s.check.reasons.join(' ')}
                  </p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {s.firm.name} · uploaded {formatDate(s.uploadedAt, true)}
                  </p>
                </div>
                <StatusDot tone={state.tone}>{state.label}</StatusDot>
              </Link>
            );
          })}
        </Section>
      )}
      {differences.length > 0 && (
        <Section
          title="Amount differs from the decision"
          text="Open the case to compare both amounts."
        >
          {differences.map((d) => (
            <Link
              key={d.claimId}
              href={`/claims/${d.claimId}`}
              className="flex flex-col gap-1 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm hover:bg-gray-50 sm:flex-row sm:justify-between"
            >
              <span className="font-medium text-gray-900">
                {d.name || 'Unnamed case'}
              </span>
              <span className="text-gray-600">
                {eur(d.amountReceived)} received, value date {day(d.valueDate)}
              </span>
            </Link>
          ))}
        </Section>
      )}
      {lines.length > 0 && (
        <Section
          title="Payments"
          text="Assign each refund to its case, or dismiss it if it is not a refund. Assigning records “Funds received” and fixes the fee. The invoice and the client’s invitation follow once the published decision is matched to these funds; for CompanyPension right away."
        >
          {lines.map((l) => (
            <PaymentCard key={l.id} line={l} />
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      <p className="mb-3 mt-0.5 max-w-3xl text-xs text-gray-500">{text}</p>
      <div className="space-y-3">{children}</div>
    </section>
  );
}
