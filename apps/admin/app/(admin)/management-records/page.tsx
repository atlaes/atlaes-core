'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import { MANAGEMENT_KEY, getManagementRecords } from '@/lib/management-api';
import {
  METRICS,
  SERVICE_LABELS,
  bucketLabel,
  dashboardHref,
  eurText,
  isBucket,
  isMetric,
  metricLabel,
  observedText,
  parseScope,
  periodText,
  recordsHref,
} from '@/lib/management-rules';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Pagination,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';

/** The cases behind one figure of Home → Management. */
export default function ManagementRecordsPage() {
  return (
    <ManagerOnlyPage
      capability="finance.view"
      title="Management"
      message="Only managers can open these figures"
    >
      <Records />
    </ManagerOnlyPage>
  );
}

function Records() {
  const router = useRouter();
  const params = useSearchParams();
  const asked = params.get('metric');
  const metric = isMetric(asked) ? asked : 'orders';
  const scope = parseScope(params);
  const wanted = params.get('bucket');
  const bucket = isBucket(wanted) ? wanted : undefined;
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const q = useQuery({
    queryKey: [
      ...MANAGEMENT_KEY,
      'records',
      metric,
      scope.service,
      scope.month,
      bucket ?? null,
      page,
    ],
    queryFn: () => getManagementRecords(metric, { ...scope, bucket, page }),
    placeholderData: keepPreviousData,
  });
  const text = METRICS[metric];
  const d = q.data;
  return (
    <div>
      <PageHeader
        back={{ href: dashboardHref(scope), label: 'Management' }}
        title={metricLabel(metric, scope.service)}
        subtitle={[
          SERVICE_LABELS[scope.service],
          periodText(metric, scope.month),
          d?.bucket && `can be filed: ${bucketLabel(d.bucket)}`,
          d && `as of ${observedText(d.observedAt)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      />
      {q.isLoading ? (
        <Spinner full />
      ) : !d || q.isError ? (
        <ErrorText error={q.error} fallback="Could not load the list" />
      ) : !d.total ? (
        <EmptyState title="No cases" />
      ) : (
        <>
          <p className="mb-2 text-sm text-gray-600">
            {d.total} {d.total === 1 ? 'entry' : 'entries'}
            {text.amount && ` · ${eurText(d.totalCents)}`}
          </p>
          <Table>
            <TableHead>
              <Th>Client</Th>
              {text.stage && <Th>Status</Th>}
              {text.date && <Th>{text.date}</Th>}
              {text.until && <Th>{text.until}</Th>}
              {text.amount && <Th align="right">{text.amount}</Th>}
            </TableHead>
            <TableBody>
              {d.rows.map((r) => (
                <tr key={r.key}>
                  <Td nowrap={false}>
                    <Link
                      href={`/claims/${r.claimId}`}
                      className="text-gray-900 hover:underline"
                    >
                      {r.client}
                    </Link>
                    <div className="text-xs text-gray-500">
                      {r.reference
                        ? `AZ ${r.reference}`
                        : `Claim ${r.claimId.slice(0, 8)}`}
                    </div>
                  </Td>
                  {text.stage && <Td nowrap={false}>{r.stage ?? '—'}</Td>}
                  {text.date && <Td>{formatDate(r.date)}</Td>}
                  {text.until && <Td>{formatDate(r.until)}</Td>}
                  {text.amount && (
                    <Td align="right">
                      {r.amountCents == null
                        ? 'Not known'
                        : eurText(r.amountCents)}
                    </Td>
                  )}
                </tr>
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={d.page}
            limit={d.limit}
            total={d.total}
            onPage={(p) =>
              router.replace(recordsHref(metric, scope, { bucket, page: p }))
            }
          />
        </>
      )}
    </div>
  );
}
