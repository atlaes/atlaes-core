'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { MailWarning } from 'lucide-react';
import { TEMPLATE_LABELS } from '@/components/EscrowPayoutCard';
import { getStuckEmails } from '@/lib/payouts-overview-api';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';

/** Payout e-mails that were started and never confirmed. Changes nothing. */
export default function StuckEmailsPage() {
  const q = useQuery({
    queryKey: ['admin-stuck-payout-emails'],
    queryFn: getStuckEmails,
  });
  const items = q.data?.items ?? [];
  return (
    <div>
      <PageHeader
        title="Payout e-mails without confirmation"
        subtitle="These e-mails were started but never confirmed as sent. The client may not have them, and the platform does not send them again. Check whether the client knows, write to the client if needed, then close the task on the claim."
        back={{ href: '/payouts', label: 'Payouts' }}
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorText error={q.error} fallback="Could not load the e-mails" />
      ) : !items.length ? (
        <EmptyState
          icon={<MailWarning className="h-8 w-8" />}
          title="No payout e-mail waits for a check"
        />
      ) : (
        <>
          <p className="mb-3 text-sm text-gray-700">
            {q.data!.total} to check
            {q.data!.total > items.length
              ? `, the latest ${items.length} are shown`
              : ''}
          </p>
          <Table>
            <TableHead>
              <Th>Client</Th>
              <Th>E-mail</Th>
              <Th>Started</Th>
              <Th>Task</Th>
            </TableHead>
            <TableBody>
              {items.map((m) => (
                <tr key={m.id}>
                  <Td>
                    <Link
                      href={`/claims/${m.claimId}#payout`}
                      className="text-blue-700 hover:underline"
                    >
                      {m.client ?? 'Without a name'}
                    </Link>
                  </Td>
                  <Td>{TEMPLATE_LABELS[m.template] ?? m.template}</Td>
                  <Td>{formatDate(m.startedAt, true)}</Td>
                  <Td>
                    {m.hasTask
                      ? 'Open on the claim'
                      : 'Opens when earlier ones are closed'}
                  </Td>
                </tr>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}
