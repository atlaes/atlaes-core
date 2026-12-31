'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import {
  LAW_FIRM_MONITOR_KEY,
  getMonitorRecords,
  type MonitorCase,
  type MonitorChoice,
  type MonitorList,
  type MonitorUpload,
} from '@/lib/law-firm-monitor-api';
import {
  MONITOR_LISTS,
  monitorHref,
  monitorLabel,
  monitorState,
  shortFirmName,
} from '@/lib/law-firm-monitor-rules';
import { monthLabel, monthOptions } from '@/lib/management-rules';
import {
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

/** The records behind the law firm figures of Home → Management. */
export default function LawFirmMonitorPage() {
  return (
    <ManagerOnlyPage
      capability="team.view"
      title="Law firm"
      message="Only managers can open these figures"
    >
      <Records />
    </ManagerOnlyPage>
  );
}

function Records() {
  const params = useSearchParams();
  const asked = params.get('list') as MonitorList;
  // Unknown or not over: this month, as the server takes it.
  const month = monthOptions().find((m) => m === params.get('month'));
  const choice: MonitorChoice = {
    month,
    posted: params.get('posted') === 'any' ? 'any' : undefined,
  };
  const list = MONITOR_LISTS.includes(asked) ? asked : 'awaiting';
  const q = useQuery({
    queryKey: [...LAW_FIRM_MONITOR_KEY, list, choice],
    queryFn: () => getMonitorRecords(list, choice),
  });
  const files = list === 'letters' || list === 'statements';
  const label = (l: MonitorList) =>
    q.data
      ? monitorLabel(
          l,
          shortFirmName(q.data.firm),
          q.data.thresholds,
          month && monthLabel(month)
        )
      : '…';
  const rows = q.data ? (files ? q.data.uploads : q.data.cases).length : 0;
  return (
    <div>
      <PageHeader
        title={q.data ? label(list) : 'Law firm'}
        subtitle={
          files
            ? 'Successful uploads of the law firm, newest first. Repeated files and uploads by ATLAES are left out.'
            : 'German pension refunds handed to the law firm, longest waiting first.'
        }
      />
      <nav aria-label="Lists" className="mb-4 flex flex-wrap gap-1.5 text-sm">
        {MONITOR_LISTS.map((l) => (
          <Link
            key={l}
            href={monitorHref(l, choice)}
            aria-current={l === list ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 ${
              l === list
                ? 'bg-gray-900 text-white'
                : 'bg-gray-100 text-gray-700'
            }`}
          >
            {label(l)}
          </Link>
        ))}
      </nav>
      {q.isLoading ? (
        <Spinner full />
      ) : q.isError || !q.data ? (
        <ErrorText error={q.error} fallback="Could not load the list" />
      ) : rows === 0 ? (
        <EmptyState title="Nothing here" />
      ) : files ? (
        <Uploads rows={q.data.uploads} statements={list === 'statements'} />
      ) : (
        <Cases rows={q.data.cases} />
      )}
      {files && rows >= 100 && (
        <p className="mt-2 text-xs text-gray-500">The latest 100 are shown.</p>
      )}
      {rows > 0 && !files && (
        <p className="mt-2 text-xs text-gray-500">{rows} in total</p>
      )}
    </div>
  );
}

function Cases({ rows }: { rows: MonitorCase[] }) {
  return (
    <Table minWidth={720}>
      <TableHead>
        <Th>Client</Th>
        <Th>Released</Th>
        <Th>Downloaded</Th>
        <Th>Submitted to DRV</Th>
        <Th>State</Th>
        <Th align="right">Days since release</Th>
      </TableHead>
      <TableBody>
        {rows.map((c) => (
          <tr key={`${c.claimId}-${c.releasedOn}-${c.secondApplication}`}>
            <Td nowrap={false}>
              <Link
                href={`/claims/${c.claimId}`}
                className="text-gray-900 hover:underline"
              >
                {c.claimant}
              </Link>
              <div className="text-xs text-gray-500">
                {c.lawFirmRef
                  ? `AZ ${c.lawFirmRef}`
                  : `Claim ${c.claimId.slice(0, 8)}`}
                {c.secondApplication && ' · second application'}
              </div>
            </Td>
            <Td>{formatDate(c.releasedOn)}</Td>
            <Td>{c.downloadedOn ? formatDate(c.downloadedOn) : '—'}</Td>
            <Td>{c.postedOn ? formatDate(c.postedOn) : '—'}</Td>
            <Td>
              <StatusDot
                tone={c.postedOn ? 'good' : c.overdue ? 'wait' : 'neutral'}
              >
                {monitorState(c)}
              </StatusDot>
            </Td>
            <Td align="right">{c.days}</Td>
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}

function Uploads({
  rows,
  statements,
}: {
  rows: MonitorUpload[];
  statements: boolean;
}) {
  return (
    <Table minWidth={640}>
      <TableHead>
        <Th>File</Th>
        <Th>Uploaded</Th>
        <Th>By</Th>
        {statements ? <Th>Bookings</Th> : <Th>Case</Th>}
        {statements && <Th>Covered through</Th>}
      </TableHead>
      <TableBody>
        {rows.map((u) => (
          <tr key={u.id}>
            <Td nowrap={false} className="break-words">
              {u.fileName}
            </Td>
            <Td>{formatDate(u.uploadedAt, true)}</Td>
            <Td nowrap={false} className="break-words">
              {u.uploadedBy ?? '—'}
            </Td>
            {statements ? (
              <Td>{u.lines}</Td>
            ) : (
              <Td>
                {u.claimId ? (
                  <Link
                    href={`/claims/${u.claimId}?tab=documents`}
                    className="text-blue-600 underline"
                  >
                    Open claim
                  </Link>
                ) : (
                  <Link href="/letters" className="text-blue-600 underline">
                    Not filed yet
                  </Link>
                )}
              </Td>
            )}
            {statements && (
              <Td>{u.coveredThrough ? formatDate(u.coveredThrough) : '—'}</Td>
            )}
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}
