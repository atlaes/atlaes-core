'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  getOutsidePayments,
  OUTSIDE_PAYMENTS_KEY,
  UNMATCHED_PAYMENTS_KEY,
} from '@/lib/reconciliation-api';
import { OutsideStatus } from '@/components/OutsideHandoff';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import { ErrorText, formatDate } from '@/components/ui';

const eur = (n: number | null) =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: 'EUR',
      }).format(n);

/** Payments of cases that are not on the platform; nothing is booked. */
export function OutsidePayments() {
  const mayTakeBack = useCan()('money.reassign');
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: OUTSIDE_PAYMENTS_KEY,
    queryFn: getOutsidePayments,
  });
  useScrollToHash(!!list.data, 'outside');
  if (list.isError)
    return (
      <ErrorText
        error={list.error}
        fallback="Could not load the payments handled outside"
      />
    );
  if (!list.data?.length) return null;
  return (
    <section id="outside" className="mt-8 scroll-mt-24 space-y-3">
      <h2 className="text-sm font-semibold text-gray-900">
        Handled outside platform
      </h2>
      {list.data.map((p) => (
        <div
          key={p.id}
          className="space-y-3 rounded-lg border border-gray-200 bg-white px-4 py-3"
        >
          <div>
            <p className="text-sm font-medium text-gray-900">
              {eur(p.amount)} · {formatDate(p.valueDate)}
            </p>
            <p className="break-words text-xs text-gray-600">
              {p.reference || '(no reference)'}
            </p>
            <p className="break-words text-xs text-gray-500">
              {p.firm ?? 'Unknown firm'} · {p.fileName} · line {p.lineNo}
            </p>
          </div>
          <OutsideStatus
            item="payment"
            id={p.id}
            outside={p.outside}
            mayTakeBack={mayTakeBack}
            onChanged={() => {
              qc.invalidateQueries({ queryKey: OUTSIDE_PAYMENTS_KEY });
              qc.invalidateQueries({ queryKey: UNMATCHED_PAYMENTS_KEY });
            }}
          />
        </div>
      ))}
    </section>
  );
}
