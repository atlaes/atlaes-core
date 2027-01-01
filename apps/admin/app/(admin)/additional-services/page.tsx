'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  SERVICE_CHECKS_KEY,
  listServiceChecks,
  type CheckList,
} from '@/lib/service-checks-api';
import { LISTS, SCHEMES, checkState } from '@/lib/service-check-rules';
import { keepTask } from '@/lib/staff-home-rules';
import { ServiceCheckWork } from '@/components/ServiceCheckWork';
import {
  Button,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';

export default function AdditionalServicesPage() {
  const router = useRouter();
  const params = useSearchParams();
  const check = params.get('check');
  const asked = params.get('list');
  const list: CheckList =
    asked && asked in LISTS ? (asked as CheckList) : 'work';
  const go = (query: Record<string, string>) =>
    router.push(`/additional-services?${keepTask(params, query)}`);
  return (
    <div>
      <PageHeader
        title="Additional services"
        subtitle="Checks of other German pensions (GPR). Internal target for the first finding: two working days."
      />
      {check ? (
        <ServiceCheckWork key={check} id={check} onClose={() => go({ list })} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(LISTS) as CheckList[]).map((l) => (
              <Button
                key={l}
                size="sm"
                variant={l === list ? 'primary' : 'secondary'}
                aria-pressed={l === list}
                onClick={() => go({ list: l })}
              >
                {LISTS[l]}
              </Button>
            ))}
          </div>
          <Checks list={list} onOpen={(id) => go({ check: id, list })} />
        </div>
      )}
    </div>
  );
}

function Checks({
  list,
  onOpen,
}: {
  list: CheckList;
  onOpen: (id: string) => void;
}) {
  const query = useQuery({
    queryKey: [...SERVICE_CHECKS_KEY, 'list', list],
    queryFn: () => listServiceChecks(list),
  });
  if (!query.data)
    return query.isError ? (
      <ErrorText error={query.error} fallback="Could not load the checks" />
    ) : (
      <Spinner full />
    );
  if (!query.data.length) return <EmptyState title="No checks here" />;
  return (
    <Table>
      <TableHead>
        <Th>Client</Th>
        <Th>Employer</Th>
        <Th>Pension</Th>
        <Th>Requested</Th>
        <Th>Due</Th>
        <Th>Owner</Th>
        <Th>Status</Th>
      </TableHead>
      <TableBody>
        {query.data.map((c) => {
          const state = checkState(c);
          return (
            <tr key={c.id}>
              <Td nowrap={false}>
                <button
                  onClick={() => onOpen(c.id)}
                  className="text-left font-medium text-brand-dark hover:underline"
                >
                  {c.client.name ?? c.client.email}
                </button>
              </Td>
              <Td nowrap={false}>{c.employer ?? 'Not named'}</Td>
              <Td>{SCHEMES[c.scheme]}</Td>
              <Td>{formatDate(c.requestedAt)}</Td>
              <Td>{formatDate(c.dueDate)}</Td>
              <Td>{c.owner ?? '—'}</Td>
              <Td nowrap={false}>
                <StatusDot tone={state.tone} wrap>
                  {state.text}
                </StatusDot>
              </Td>
            </tr>
          );
        })}
      </TableBody>
    </Table>
  );
}
