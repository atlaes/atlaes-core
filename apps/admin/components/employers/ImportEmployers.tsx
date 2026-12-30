'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  ErrorText,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
} from '@/components/ui';
import {
  EMPLOYERS_KEY,
  importEmployers,
  type ImportAction,
  type ImportResult,
} from '@/lib/employers-api';
import {
  IMPORT_LABELS,
  canImport,
  importRowLabel,
  importRowsToShow,
} from '@/lib/employer-rules';

const MAX_SHOWN = 200;

/** Import of the suggestions file, with a dry run first. */
export function ImportEmployers({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const run = useMutation({
    mutationFn: (dryRun: boolean) => importEmployers(file!.text, dryRun),
    onSuccess: async (r) => {
      setResult(r);
      if (!r.dryRun)
        await queryClient.invalidateQueries({ queryKey: EMPLOYERS_KEY });
    },
  });
  const rows = importRowsToShow(result?.rows ?? []);
  return (
    <section className="mb-6 rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-base font-semibold text-gray-900">
        Import suggestions
      </h2>
      <p className="mb-3 mt-1 max-w-2xl text-sm text-gray-500">
        A CSV file with the columns seed_id, employer_name, city_hint and
        search_aliases (other names separated by |). Check it with a dry run
        first. Entries staff added or changed stay as they are, nothing is
        merged or deleted, and importing the same file again adds nothing.
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        className="block text-sm"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          setResult(null);
          setFile(f ? { name: f.name, text: await f.text() } : null);
        }}
      />
      <div className="mt-3 flex gap-2">
        <Button
          disabled={!file || run.isPending}
          onClick={() => run.mutate(true)}
        >
          Dry run
        </Button>
        <Button
          variant="primary"
          disabled={!file || run.isPending || !canImport(result)}
          onClick={() => run.mutate(false)}
        >
          Import
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {run.isError && (
        <div className="mt-2">
          <ErrorText error={run.error} fallback="Import failed" />
        </div>
      )}
      {result && (
        <div className="mt-4 text-sm text-gray-700">
          <p className="font-medium text-gray-900">
            {result.dryRun ? 'Dry run, nothing saved yet' : 'Imported'}
          </p>
          <p>
            {(Object.keys(IMPORT_LABELS) as ImportAction[])
              .map((a) => `${IMPORT_LABELS[a]}: ${result.counts[a]}`)
              .join(' · ')}
          </p>
          {rows.length > 0 && (
            <div className="mt-2">
              <Table minWidth={760}>
                <TableHead>
                  <Th>Row</Th>
                  <Th>Employer</Th>
                  <Th>Result</Th>
                  <Th>To check</Th>
                </TableHead>
                <TableBody>
                  {rows.slice(0, MAX_SHOWN).map((r) => (
                    <tr key={r.row}>
                      <Td>{r.row}</Td>
                      <Td nowrap={false}>
                        {r.name || '—'}
                        {r.city && (
                          <span className="text-gray-400"> · {r.city}</span>
                        )}
                      </Td>
                      <Td>{importRowLabel(r)}</Td>
                      <Td nowrap={false} className="text-amber-800">
                        {r.reason ??
                          (r.similar.length
                            ? `Similar: ${r.similar.join(', ')}`
                            : '')}
                      </Td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {rows.length > MAX_SHOWN && (
                <p className="mt-1 text-xs text-gray-500">
                  The first {MAX_SHOWN} of {rows.length} rows.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
