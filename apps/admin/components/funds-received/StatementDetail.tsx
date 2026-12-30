'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  downloadOriginal,
  FUNDS_KEY,
  getColumns,
  getStatement,
  processStatement,
  savePeriod,
  type BankStatement,
  type ColumnMap,
  type ColumnMeaning,
  type StatementRow,
} from '@/lib/funds-received-api';
import {
  canProcess,
  day,
  eur,
  LINE_STATES,
  PERIOD_SOURCES,
  periodText,
  questionsToAsk,
} from '@/lib/funds-received-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  inputClass,
} from '@/components/ui';

/** One bank statement: what became of every row, and what staff can do. */
export function StatementDetail({ id }: { id: string }) {
  const detail = useQuery({
    queryKey: [FUNDS_KEY, 'statement', id],
    queryFn: () => getStatement(id),
  });
  if (detail.isLoading) return <Spinner />;
  if (!detail.data)
    return (
      <div className="border-t border-gray-100 px-4 py-4">
        <ErrorText
          error={detail.error}
          fallback="Could not load the statement"
        />
      </div>
    );
  const { statement: s, lines } = detail.data;
  const problem = s.error ?? s.check.reasons.join(' ');
  return (
    <div className="space-y-4 border-t border-gray-100 px-4 py-4">
      {problem && (
        <p className="break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {problem}
        </p>
      )}
      <Original statement={s} />
      {canProcess(s) && <ProcessForm key={s.state} statement={s} />}
      {s.state === 'done' && <PeriodForm statement={s} />}
      {lines.length > 0 && <Rows lines={lines} />}
    </div>
  );
}

function Original({ statement: s }: { statement: BankStatement }) {
  const can = useCan();
  const file = useMutation({ mutationFn: () => downloadOriginal(s) });
  // An older import may have its file without knowing it: the server looks.
  if (s.state === 'not_stored' || !can('statements.download')) return null;
  return (
    <div className="space-y-2">
      <Button size="sm" disabled={file.isPending} onClick={() => file.mutate()}>
        {file.isPending ? 'Downloading…' : 'Download the original'}
      </Button>
      <p className="text-xs text-gray-500">Each download is logged.</p>
      {file.isError && (
        <ErrorText error={file.error} fallback="Could not download the file" />
      )}
    </div>
  );
}

type MappedField = 'valueDate' | 'amount' | 'reference' | 'payer';
const FIELDS: { key: MappedField; label: string; optional?: boolean }[] = [
  { key: 'valueDate', label: 'Value date' },
  { key: 'amount', label: 'Amount' },
  { key: 'reference', label: 'Payment reference' },
  { key: 'payer', label: 'Payer (optional)', optional: true },
];

function ProcessForm({ statement: s }: { statement: BankStatement }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Partial<ColumnMap>>({});
  const suggested = useQuery({
    queryKey: [FUNDS_KEY, 'columns', s.id],
    queryFn: () => getColumns(s.id, {}),
    // Also after a failure: the columns may have been the reason.
    enabled: s.state !== 'received',
    retry: false,
  });
  const map = { ...suggested.data?.suggestedMap, ...picked };
  // The questions depend on the columns chosen.
  const choice = FIELDS.map((f) => map[f.key] ?? '');
  const columns = useQuery({
    queryKey: [FUNDS_KEY, 'columns', s.id, ...choice],
    queryFn: () => getColumns(s.id, map),
    enabled: !!suggested.data,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const setMeaning = (header: string, meaning: ColumnMeaning) =>
    setPicked((p) => ({
      ...p,
      meanings: { ...map.meanings, ...p.meanings, [header]: meaning },
    }));
  const run = useMutation({
    mutationFn: () =>
      processStatement(
        s.id,
        columns.data
          ? { ...(map as ColumnMap), payer: map.payer || null }
          : undefined
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  if (suggested.isLoading || columns.isLoading) return <Spinner />;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run.mutate();
      }}
    >
      {columns.data && (
        <>
          <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Which column is which?
          </h3>
          <div className="grid gap-3 sm:grid-cols-4">
            {FIELDS.map((f) => (
              <Field
                key={f.key}
                label={f.label}
                htmlFor={`column-${f.key}-${s.id}`}
              >
                <select
                  id={`column-${f.key}-${s.id}`}
                  required={!f.optional}
                  className={inputClass}
                  value={map[f.key] ?? ''}
                  onChange={(e) =>
                    setPicked((p) => ({ ...p, [f.key]: e.target.value }))
                  }
                >
                  <option value="">{f.optional ? 'None' : 'Choose'}</option>
                  {columns.data.headers.map((h, i) => (
                    <option key={i} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <Table minWidth={480}>
            <TableHead>
              {columns.data.headers.map((h, i) => (
                <Th key={i}>{h}</Th>
              ))}
            </TableHead>
            <TableBody>
              {columns.data.sampleRows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <Td key={j}>{cell}</Td>
                  ))}
                </tr>
              ))}
            </TableBody>
          </Table>
          {questionsToAsk(columns.data.questions, map.meanings).map((q) =>
            q.kind === 'signed' ? (
              <Field
                key="signed"
                label="How does this file show outgoing payments?"
                htmlFor={`signed-${s.id}`}
              >
                <select
                  id={`signed-${s.id}`}
                  required
                  className={inputClass}
                  value={
                    map.amountSigned === undefined
                      ? ''
                      : String(map.amountSigned)
                  }
                  onChange={(e) =>
                    setPicked((p) => ({
                      ...p,
                      amountSigned: e.target.value
                        ? e.target.value === 'true'
                        : undefined,
                    }))
                  }
                >
                  <option value="">Choose</option>
                  <option value="true">
                    With a minus. Every amount without a minus came in
                  </option>
                  <option value="false">
                    It does not show them. Every row waits for a check
                  </option>
                </select>
              </Field>
            ) : (
              <Field
                key={`column-${q.header}`}
                label={`What does the column "${q.header}" say? (${q.values.join(', ')})`}
                htmlFor={`meaning-${q.header}-${s.id}`}
              >
                <select
                  id={`meaning-${q.header}-${s.id}`}
                  required
                  className={inputClass}
                  value={map.meanings?.[q.header] ?? ''}
                  onChange={(e) =>
                    setMeaning(q.header, e.target.value as ColumnMeaning)
                  }
                >
                  <option value="" disabled>
                    Choose
                  </option>
                  <option value="marks">
                    Whether the payment came in or went out
                  </option>
                  <option value="none">Nothing about the direction</option>
                </select>
              </Field>
            )
          )}
          <p className="text-xs text-gray-500">
            Your answers are kept for later files with exactly these columns.
            Rows that do not say clearly whether the money came in are not
            booked and wait under Needs attention.
          </p>
        </>
      )}
      <Button
        type="submit"
        size="sm"
        variant="primary"
        disabled={run.isPending || columns.isPlaceholderData}
      >
        {run.isPending
          ? 'Processing…'
          : columns.data
            ? 'Process with these columns'
            : 'Process again'}
      </Button>
      {run.isError && (
        <ErrorText error={run.error} fallback="Could not process the file" />
      )}
    </form>
  );
}

function PeriodForm({ statement: s }: { statement: BankStatement }) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [from, setFrom] = useState(s.period?.from ?? '');
  const [to, setTo] = useState(s.period?.to ?? '');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => savePeriod(s.id, { from, to, note: note.trim() }),
    onSuccess: () => {
      setEdit(false);
      qc.invalidateQueries({ queryKey: [FUNDS_KEY] });
    },
  });
  const source = s.period?.source;
  return (
    <div className="space-y-2 text-sm text-gray-700">
      <p>
        <span className="text-gray-500">Period covered:</span> {periodText(s)}
        {source && ` (${PERIOD_SOURCES[source] ?? source})`}
        {s.period?.note && ` · ${s.period.note}`}{' '}
        {!edit && (
          <button
            type="button"
            onClick={() => setEdit(true)}
            className="text-brand-dark hover:underline"
          >
            Correct
          </button>
        )}
      </p>
      {edit && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="From" htmlFor={`from-${s.id}`}>
            <input
              id={`from-${s.id}`}
              type="date"
              required
              className={inputClass}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="To" htmlFor={`to-${s.id}`}>
            <input
              id={`to-${s.id}`}
              type="date"
              required
              className={inputClass}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <Field label="Where did you read it?" htmlFor={`why-${s.id}`}>
            <input
              id={`why-${s.id}`}
              required
              minLength={3}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. stated on the PDF statement"
            />
          </Field>
          <Button type="submit" size="sm" disabled={save.isPending}>
            Save the period
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setEdit(false)}
          >
            Cancel
          </Button>
        </form>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the period" />
      )}
    </div>
  );
}

function Rows({ lines }: { lines: StatementRow[] }) {
  return (
    <Table minWidth={860}>
      <TableHead>
        <Th>Line</Th>
        <Th>Booked</Th>
        <Th>Value date</Th>
        <Th align="right">Amount</Th>
        <Th>Reference and payer</Th>
        <Th>Outcome</Th>
      </TableHead>
      <TableBody>
        {lines.map((l) => (
          <tr key={l.id} className="align-top">
            <Td>{l.lineNo}</Td>
            <Td>{day(l.bookingDate)}</Td>
            <Td>{day(l.valueDate)}</Td>
            <Td align="right">{eur(l.amount)}</Td>
            <Td nowrap={false} className="max-w-sm break-words">
              {l.reference || '(no reference)'}
              {l.payer && (
                <span className="block text-xs text-gray-500">{l.payer}</span>
              )}
            </Td>
            <Td nowrap={false} className="max-w-sm break-words">
              <StatusDot tone={LINE_STATES[l.status].tone}>
                {LINE_STATES[l.status].label}
              </StatusDot>
              {l.matchedCase && (
                <Link
                  href={`/claims/${l.matchedCase.claimId}`}
                  className="block text-brand-dark hover:underline"
                >
                  {l.matchedCase.name || 'Unnamed case'}
                </Link>
              )}
              {l.resolutionNote && (
                <span className="block text-xs text-gray-500">
                  {l.resolutionNote}
                </span>
              )}
            </Td>
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}
