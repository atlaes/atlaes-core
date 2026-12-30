'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { FUNDS_MONITORING_KEY, getMonitoring } from '@/lib/funds-received-api';
import { statementWarnings } from '@/lib/funds-received-rules';

/**
 * A law firm has not uploaded a bank statement for the days set in
 * Settings, or no statement covers some working days. For staff only: the platform writes to nobody about it.
 */
export function StatementWarning({ link = false }: { link?: boolean }) {
  const casework = useCan()('cases.work');
  const firms = useQuery({
    queryKey: FUNDS_MONITORING_KEY,
    queryFn: getMonitoring,
    enabled: casework,
    refetchInterval: 10 * 60_000,
  });
  const warnings = statementWarnings(casework ? (firms.data ?? []) : []);
  if (!warnings.length) return null;
  return (
    <div
      role="status"
      className="mb-5 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800"
    >
      {warnings.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {link && (
        <Link
          href="/payments?tab=statements"
          className="font-medium hover:underline"
        >
          Open bank statements
        </Link>
      )}
    </div>
  );
}
