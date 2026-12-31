'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { PRIVACY_KEY, getPrivacyRequests } from '@/lib/privacy-api';
import { REQUEST_KINDS, requestState } from '@/lib/privacy-rules';
import { keepTask } from '@/lib/staff-home-rules';
import { CreatePrivacyRequest, nameOf } from '@/components/PrivacyRequestsCard';
import { PrivacyRequestWork } from '@/components/PrivacyRequestWork';
import { RetentionPanel } from '@/components/RetentionPanel';
import { TestDataPanel } from '@/components/TestDataPanel';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import {
  Button,
  EmptyState,
  ErrorText,
  PageHeader,
  Pagination,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';

const TABS = {
  open: 'Open requests',
  completed: 'Completed requests',
  retention: 'Retention',
  test_data: 'Test data',
} as const;
type Tab = keyof typeof TABS;

export default function PrivacyRequestsPage() {
  return (
    <ManagerOnlyPage
      capability="privacy.manage"
      title="Privacy requests"
      message="Only managers can open the privacy requests"
    >
      <Content />
    </ManagerOnlyPage>
  );
}

function Content() {
  const router = useRouter();
  const params = useSearchParams();
  const request = params.get('request');
  const batch = params.get('batch');
  const asked = params.get('tab');
  const tab: Tab = batch
    ? 'retention'
    : asked && asked in TABS
      ? (asked as Tab)
      : 'open';
  // The address says what is open, so that a task and "back" lead here.
  const go = (query: Record<string, string>) =>
    router.push(`/privacy-requests?${keepTask(params, query)}`);
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <PageHeader
        title="Privacy requests"
        subtitle="Requests of single persons, and trial runs of the retention rules (GPR)"
        actions={
          (tab === 'open' || tab === 'completed') &&
          !request &&
          !creating && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              Create privacy request
            </Button>
          )
        }
      />
      {request ? (
        <PrivacyRequestWork id={request} onClose={() => go({ tab })} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(TABS) as Tab[]).map((t) => (
              <Button
                key={t}
                size="sm"
                variant={t === tab ? 'primary' : 'secondary'}
                aria-pressed={t === tab}
                onClick={() => go({ tab: t })}
              >
                {TABS[t]}
              </Button>
            ))}
          </div>
          {creating && (tab === 'open' || tab === 'completed') && (
            <div className="space-y-2">
              <p className="text-sm text-gray-600">
                For someone without a claim or an enquiry. Otherwise create it
                on the claim or the enquiry, so that they are linked.
              </p>
              <CreatePrivacyRequest
                onClose={() => setCreating(false)}
                onSaved={(id) => {
                  setCreating(false);
                  go({ request: id });
                }}
              />
            </div>
          )}
          {tab === 'retention' ? (
            <RetentionPanel
              batchId={batch}
              onBatch={(id) => go(id ? { batch: id } : { tab: 'retention' })}
            />
          ) : tab === 'test_data' ? (
            <TestDataPanel />
          ) : (
            <Requests
              key={tab}
              view={tab}
              onOpen={(id) => go({ request: id, tab })}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Requests({
  view,
  onOpen,
}: {
  view: 'open' | 'completed';
  onOpen: (id: string) => void;
}) {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: [...PRIVACY_KEY, 'list', view, page],
    queryFn: () => getPrivacyRequests(view, page),
    placeholderData: keepPreviousData,
  });
  const d = list.data;
  if (!d)
    return list.isError ? (
      <ErrorText error={list.error} fallback="Could not load the requests" />
    ) : (
      <Spinner full />
    );
  if (!d.requests.length)
    return (
      <EmptyState
        title={
          view === 'open' ? 'No open requests' : 'No completed requests yet'
        }
      />
    );
  return (
    <>
      <Table>
        <TableHead>
          <Th>Person</Th>
          <Th>Request</Th>
          <Th>Received</Th>
          <Th>{view === 'open' ? 'Answer due' : 'Completed'}</Th>
          <Th>Owner</Th>
          <Th>Status</Th>
        </TableHead>
        <TableBody>
          {d.requests.map((r) => {
            const state = requestState(r);
            return (
              <tr key={r.id}>
                <Td nowrap={false}>
                  <button
                    onClick={() => onOpen(r.id)}
                    className="text-left font-medium text-brand-dark hover:underline"
                  >
                    {r.person.name ?? r.person.email}
                  </button>
                </Td>
                <Td>{REQUEST_KINDS[r.kind]}</Td>
                <Td>{formatDate(r.receivedOn)}</Td>
                <Td>
                  {formatDate(
                    view === 'open' ? r.responseDueOn : r.completedAt
                  )}
                </Td>
                <Td>{nameOf(r.owner)}</Td>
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
      <Pagination
        page={d.page}
        limit={d.limit}
        total={view === 'open' ? d.open : d.completed}
        onPage={setPage}
      />
    </>
  );
}
