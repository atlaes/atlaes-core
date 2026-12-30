'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AddEmployer } from '@/components/employers/AddEmployer';
import { ImportEmployers } from '@/components/employers/ImportEmployers';
import {
  Button,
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
  inputClass,
} from '@/components/ui';
import { EMPLOYERS_KEY, listEmployers } from '@/lib/employers-api';
import {
  KIND_LABELS,
  NO_FILTERS,
  evidenceSummary,
  listParams,
} from '@/lib/employer-rules';

/** The employer directory behind the suggestions in the client forms. */
export default function EmployersPage() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<'add' | 'import' | null>(null);
  const params = listParams(filters, page);
  const list = useQuery({
    queryKey: [...EMPLOYERS_KEY, 'list', params],
    queryFn: () => listEmployers(params),
    placeholderData: keepPreviousData,
  });
  const set = (over: Partial<typeof filters>) => {
    setFilters({ ...filters, ...over });
    setPage(1);
  };
  const select = `${inputClass} sm:w-auto`;
  return (
    <div>
      <PageHeader
        title="Employers"
        subtitle="Suggestions for the employer question in the client forms. A change reaches the forms within five minutes and never alters a claim."
        actions={
          <>
            <Button onClick={() => setOpen('import')}>Import</Button>
            <Button variant="primary" onClick={() => setOpen('add')}>
              Add employer
            </Button>
          </>
        }
      />
      {open === 'add' && <AddEmployer onClose={() => setOpen(null)} />}
      {open === 'import' && <ImportEmployers onClose={() => setOpen(null)} />}

      <div className="mb-3 flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search employers"
          placeholder="Name, other name or city"
          value={filters.q}
          maxLength={255}
          onChange={(e) => set({ q: e.target.value })}
          className={`${inputClass} sm:max-w-xs`}
        />
        <select
          aria-label="Type"
          value={filters.kind}
          onChange={(e) => set({ kind: e.target.value })}
          className={select}
        >
          <option value="">All types</option>
          {Object.entries(KIND_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          <option value="none">Type not recorded</option>
        </select>
        <select
          aria-label="Scheme evidence"
          value={filters.evidence}
          onChange={(e) => set({ evidence: e.target.value })}
          className={select}
        >
          <option value="">With or without evidence</option>
          <option value="yes">With scheme evidence</option>
          <option value="no">Without scheme evidence</option>
        </select>
        <select
          aria-label="Shown to clients"
          value={filters.shown}
          onChange={(e) => set({ shown: e.target.value })}
          className={select}
        >
          <option value="active">Suggested to clients</option>
          <option value="hidden">Hidden</option>
          <option value="all">All</option>
        </select>
      </div>

      {list.isLoading ? (
        <Spinner />
      ) : list.isError || !list.data ? (
        <ErrorText error={list.error} fallback="Could not load the employers" />
      ) : !list.data.total ? (
        <EmptyState title="No employer found" />
      ) : (
        <>
          <p className="mb-2 text-sm text-gray-500">
            {list.data.total} {list.data.total === 1 ? 'employer' : 'employers'}
          </p>
          <Table>
            <TableHead>
              <Th>Name</Th>
              <Th>City</Th>
              <Th>Type</Th>
              <Th>Scheme evidence</Th>
              <Th>Other names</Th>
            </TableHead>
            <TableBody>
              {list.data.employers.map((e) => (
                <tr key={e.id}>
                  <Td nowrap={false}>
                    <Link
                      href={`/employers/${e.id}`}
                      className="font-medium text-brand-dark hover:underline"
                    >
                      {e.name}
                    </Link>
                    {!e.isActive && (
                      <span className="text-gray-400"> · hidden</span>
                    )}
                  </Td>
                  <Td>{e.city ?? '—'}</Td>
                  <Td>{e.kind ? KIND_LABELS[e.kind] : '—'}</Td>
                  <Td nowrap={false}>{evidenceSummary(e.evidence) || '—'}</Td>
                  <Td nowrap={false} className="text-gray-500">
                    {e.aliases.join(', ')}
                  </Td>
                </tr>
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={list.data.page}
            limit={list.data.limit}
            total={list.data.total}
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}
