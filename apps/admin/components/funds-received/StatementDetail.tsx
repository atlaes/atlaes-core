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
  tryColumns,
  type BankStatement,
  type ColumnEffect,
  type ColumnMap,
  type ColumnMeaning,
  type EffectGroup,
  type FileSummary,
  type StatementRow,
} from '@/lib/funds-received-api';
import {
  allRowsShown,
  balanceText,
  canProcess,
  day,
  effectGroups,
  effectPeriod,
  eur,
  LINE_STATES,
  overrideText,
  PERIOD_SOURCES,
  periodText,
  questionsToAsk,
  skippedReasons,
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
import { UndoForm } from './UndoForm';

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
      {s.override && (
        <div className="break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>{overrideText(s.override.reason, s.override.by)}</p>
          {s.override.refusals.map((text) => (
            <p key={text} className="mt-1 text-xs">
              {text}
            </p>
          ))}
        </div>
      )}
      {s.confirmed && (
        <p className="break-words text-sm text-gray-700">
          Summary confirmed on {day(s.confirmed.at)}
          {s.confirmed.by && ` by ${s.confirmed.by}`}.
        </p>
      )}
      <Original statement={s} />
      {canProcess(s) && <ProcessForm key={s.state} statement={s} />}
      {s.state === 'done' && <PeriodForm statement={s} />}
      <UndoForm statement={s} />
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
    queryFn: () => getColumns(s.id),
    // Also after a failure: the columns may have been the reason.
    enabled: s.state !== 'received',
    retry: false,
  });
  const map = { ...suggested.data?.suggestedMap, ...picked };
  const chosen = FIELDS.every((f) => f.optional || map[f.key]);
  const answer = { ...(map as ColumnMap), payer: map.payer || null };
  // The questions, and what would happen, depend on the choice.
  const tried = useQuery({
    queryKey: [FUNDS_KEY, 'columns', s.id, answer],
    queryFn: () => tryColumns(s.id, answer),
    enabled: !!suggested.data && chosen,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const shown = suggested.data && (tried.data ?? suggested.data);
  const checked = chosen && !tried.isPlaceholderData ? tried.data : undefined;
  const effect = checked?.effect;
  const refused = !!checked?.refusals.length;
  const setMeaning = (header: string, meaning: ColumnMeaning) =>
    setPicked((p) => ({
      ...p,
      meanings: { ...map.meanings, ...p.meanings, [header]: meaning },
    }));
  const manager = useCan()('money.reassign');
  const summary = checked?.summary;
  const mayConfirm = summary?.confirmBy === 'staff' || manager;
  const ready =
    !suggested.data ||
    (!!effect && allRowsShown(effect) && !!summary && mayConfirm);
  const [reason, setReason] = useState('');
  const run = useMutation({
    mutationFn: () =>
      processStatement(
        s.id,
        shown ? answer : undefined,
        refused && effect
          ? {
              reason: reason.trim(),
              incoming: {
                count: effect.incoming.count,
                total: effect.incoming.total ?? 0,
              },
            }
          : undefined,
        summary?.hash
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  if (suggested.isLoading || tried.isLoading) return <Spinner />;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run.mutate();
      }}
    >
      {shown && (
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
                  {shown.headers.map((h, i) => (
                    <option key={i} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <p className="text-xs text-gray-500">
            The top of the file, to choose the columns:
          </p>
          <Table minWidth={480}>
            <TableHead>
              {shown.headers.map((h, i) => (
                <Th key={i}>{h}</Th>
              ))}
            </TableHead>
            <TableBody>
              {shown.sampleRows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <Td key={j}>{cell}</Td>
                  ))}
                </tr>
              ))}
            </TableBody>
          </Table>
          {questionsToAsk(shown.questions, map.meanings).map((q) =>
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
            ) : q.kind === 'pair' ? (
              <Field
                key="pair"
                label="Which column holds the incoming payments?"
                htmlFor={`pair-${s.id}`}
              >
                <select
                  id={`pair-${s.id}`}
                  required
                  className={inputClass}
                  value={map.incomingColumn ?? ''}
                  onChange={(e) =>
                    setPicked((p) => ({
                      ...p,
                      incomingColumn: e.target.value || undefined,
                    }))
                  }
                >
                  <option value="">Choose</option>
                  {q.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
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
          {tried.isError && (
            <ErrorText
              error={tried.error}
              fallback="Could not check the columns"
            />
          )}
          {checked?.refusals.map((text) => (
            <p
              key={text}
              role="alert"
              className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-900"
            >
              {text}
            </p>
          ))}
          {effect && summary && <Effect effect={effect} summary={summary} />}
          {summary && !mayConfirm && (
            <p className="text-sm text-gray-700">
              Check the columns and answers. If they are right, a manager has to
              confirm this file. {summary.why.join(' ')}
            </p>
          )}
          {summary && refused && manager && (
            <Field
              label="Why is it right all the same? The reason is kept with every booking."
              htmlFor={`override-${s.id}`}
            >
              <input
                id={`override-${s.id}`}
                required
                minLength={3}
                maxLength={500}
                className={inputClass}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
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
        disabled={run.isPending || !ready}
      >
        {run.isPending
          ? 'Processing…'
          : shown
            ? refused && manager
              ? 'Book it with this reason'
              : 'Confirm and book'
            : 'Process again'}
      </Button>
      {run.isError && (
        <ErrorText error={run.error} fallback="Could not process the file" />
      )}
    </form>
  );
}

/** What confirming would do to the whole file, worked out by the server. */
function Effect({
  effect,
  summary,
}: {
  effect: ColumnEffect;
  summary: FileSummary;
}) {
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <h3 className="text-sm font-medium text-gray-900">
        Nothing is booked yet. Compare this with the bank statement
      </h3>
      <p className="text-sm text-gray-700">{effectPeriod(effect)}</p>
      <p
        className={
          summary.balance.status === 'matches'
            ? 'text-sm text-gray-700'
            : 'break-words rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900'
        }
      >
        {balanceText(summary, effect)}
      </p>
      {effectGroups(effect).map((g) => (
        <div key={g.key}>
          <p className="text-sm font-medium text-gray-800">{g.label}</p>
          {g.key === 'unclear' &&
            skippedReasons(effect).map((text) => (
              <p key={text} className="break-words text-xs text-gray-600">
                {text}
              </p>
            ))}
          {g.rows.length > 0 && <EffectRows label={g.label} rows={g.rows} />}
        </div>
      ))}
    </div>
  );
}

/** Every row of a group; a long list scrolls. */
function EffectRows({
  label,
  rows,
}: {
  label: string;
  rows: EffectGroup['rows'];
}) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="mt-1 max-h-96 overflow-y-auto"
    >
      <Table minWidth={860}>
        <TableHead>
          <Th>Line</Th>
          <Th>Value date</Th>
          <Th align="right">Amount</Th>
          <Th align="right">In the file</Th>
          <Th>Payer</Th>
          <Th>Reference</Th>
          <Th>Other columns</Th>
        </TableHead>
        <TableBody>
          {rows.map((r) => (
            <tr key={r.line} className="align-top">
              <Td>{r.line}</Td>
              <Td>{day(r.valueDate)}</Td>
              <Td align="right">{eur(r.amount)}</Td>
              <Td align="right">{r.written}</Td>
              <Td nowrap={false} className="max-w-xs break-words">
                {r.payer}
              </Td>
              <Td nowrap={false} className="max-w-sm break-words">
                {r.reference || '(no reference)'}
                {r.reason && (
                  <span className="block text-xs text-gray-500">
                    {r.reason}
                  </span>
                )}
              </Td>
              <Td nowrap={false} className="max-w-sm break-words">
                {r.other}
              </Td>
            </tr>
          ))}
        </TableBody>
      </Table>
    </div>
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
