'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { checkPartnerSources } from '@/lib/partner-register-api';
import { SOURCE_RESULTS } from '@/lib/partner-rules';
import {
  Button,
  ErrorText,
  Field,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
} from '@/components/ui';

/** Partners page: compares a list of old sources with the rules of today. */
export function PartnerSourceCheck() {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [all, setAll] = useState(false);
  const check = useMutation({ mutationFn: checkPartnerSources });
  const c = check.data?.counts;
  const rows = (check.data?.rows ?? []).filter(
    (r) => all || r.result !== 'match'
  );
  return (
    <section className="mb-10">
      <h2 className="mb-2 text-base font-semibold text-gray-900">
        Check a source list
      </h2>
      <p className="mb-3 max-w-3xl text-sm text-gray-600">
        Shows which partner the platform credits for each row and where the list
        says something else. Nothing is stored or changed. The file needs a
        column Partner and at least one of Entry path, UTM source, Landing page
        or Referrer.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="CSV file" htmlFor="source-list">
          <input
            id="source-list"
            type="file"
            accept=".csv,text/csv"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              check.reset();
              setFile(f ? { name: f.name, text: await f.text() } : null);
            }}
            className="block w-full text-sm"
          />
        </Field>
        <Button
          disabled={!file || check.isPending}
          onClick={() => file && check.mutate(file.text)}
        >
          Check
        </Button>
      </div>
      {check.isError && (
        <div className="mt-2">
          <ErrorText error={check.error} fallback="Could not check the list" />
        </div>
      )}
      {c && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-gray-900">
            {c.total} rows: {c.match} agree, {c.differs} differ, {c.undecidable}{' '}
            cannot be decided. {c.websiteOnly} are known from the website alone
            and earn no commission.
          </p>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />
            Show the rows that agree too
          </label>
          {rows.length > 0 && (
            <Table minWidth={900}>
              <TableHead>
                <Th>Row</Th>
                <Th>Looked up</Th>
                <Th>In the list</Th>
                <Th>Platform</Th>
                <Th>Result</Th>
              </TableHead>
              <TableBody>
                {rows.map((r) => (
                  <tr key={r.row}>
                    <Td>{r.row}</Td>
                    <Td nowrap={false}>
                      <span className="break-all">{r.evidence || '—'}</span>
                    </Td>
                    <Td nowrap={false}>
                      {[r.expected || '—', r.expectedPlacement]
                        .filter(Boolean)
                        .join(', ')}
                    </Td>
                    <Td nowrap={false}>
                      {[r.found ?? 'no partner', r.foundPlacement]
                        .filter(Boolean)
                        .join(', ')}
                      {r.websiteOnly ? ' (website only)' : ''}
                    </Td>
                    <Td nowrap={false}>
                      {[SOURCE_RESULTS[r.result], ...r.notes].join('. ')}
                    </Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}
    </section>
  );
}
