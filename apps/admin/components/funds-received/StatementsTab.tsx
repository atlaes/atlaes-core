'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FUNDS_KEY,
  FUNDS_MONITORING_KEY,
  getMonitoring,
  getStatements,
  uploadStatement,
  type FirmMonitoring,
} from '@/lib/funds-received-api';
import {
  eur,
  monitoringText,
  outcomeText,
  periodText,
  statementState,
  uploadText,
} from '@/lib/funds-received-rules';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { SavedLayouts } from './SavedLayouts';
import { StatementDetail } from './StatementDetail';

export function StatementsTab({ initial }: { initial: string | null }) {
  const [open, setOpen] = useState<string | null>(initial);
  const firms = useQuery({
    queryKey: FUNDS_MONITORING_KEY,
    queryFn: getMonitoring,
  });
  const list = useQuery({
    queryKey: [FUNDS_KEY, 'statements'],
    queryFn: getStatements,
  });
  return (
    <div className="space-y-6">
      {firms.isError && (
        <ErrorText
          error={firms.error}
          fallback="Could not load the statement status"
        />
      )}
      {firms.data?.map((m) => (
        <section key={m.firm.id}>
          <h2 className="text-sm font-semibold text-gray-900">{m.firm.name}</h2>
          {monitoringText(m).map((text) => (
            <p key={text} className="mt-0.5 text-sm text-gray-600">
              {text}
            </p>
          ))}
        </section>
      ))}
      {!!firms.data?.length && (
        <UploadForm firms={firms.data} onUploaded={setOpen} />
      )}
      <SavedLayouts onOpenFile={setOpen} />
      {list.isLoading && <Spinner />}
      {list.isError && (
        <ErrorText
          error={list.error}
          fallback="Could not load the statements"
        />
      )}
      {list.data?.length === 0 && (
        <EmptyState title="No bank statements uploaded yet" />
      )}
      <div className="space-y-3">
        {list.data?.map((s) => {
          const state = statementState(s);
          return (
            <div
              key={s.id}
              className="rounded-lg border border-gray-200 bg-white"
            >
              <button
                onClick={() => setOpen((o) => (o === s.id ? null : s.id))}
                aria-expanded={open === s.id}
                className="flex w-full flex-col gap-2 px-4 py-3 text-left sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-gray-900">
                    {s.fileName}
                  </p>
                  <p className="mt-0.5 text-xs text-gray-600">
                    Period {periodText(s)} · {outcomeText(s)}
                    {s.totals &&
                      ` · ${eur(s.totals.credits)} received, ${eur(s.totals.booked)} on cases`}
                  </p>
                  <p className="mt-0.5 break-words text-xs text-gray-500">
                    {s.firm.name} · uploaded {formatDate(s.uploadedAt, true)}
                    {s.uploadedBy && ` by ${s.uploadedBy}`}
                    {s.uploadedVia === 'staff' && ' (ATLAES)'}
                  </p>
                </div>
                <StatusDot tone={state.tone}>{state.label}</StatusDot>
              </button>
              {open === s.id && <StatementDetail id={s.id} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The same upload as in the partner portal, for a file sent to ATLAES. */
function UploadForm({
  firms,
  onUploaded,
}: {
  firms: FirmMonitoring[];
  onUploaded: (id: string) => void;
}) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [firmId, setFirmId] = useState(
    firms.length === 1 ? firms[0].firm.id : ''
  );
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (f: File) => uploadStatement(firmId, f),
    onSuccess: (r) => {
      setFile(null);
      if (input.current) input.current.value = '';
      onUploaded(r.id);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [FUNDS_KEY] }),
  });
  return (
    <form
      className="rounded-lg border border-gray-200 bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (file) upload.mutate(file);
      }}
    >
      <h2 className="text-sm font-semibold text-gray-900">
        Upload a bank statement
      </h2>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label="Law firm" htmlFor="statement-firm">
          <select
            id="statement-firm"
            required
            className={inputClass}
            value={firmId}
            onChange={(e) => setFirmId(e.target.value)}
          >
            <option value="">Choose</option>
            {firms.map((m) => (
              <option key={m.firm.id} value={m.firm.id}>
                {m.firm.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="File (XLSX or CSV)" htmlFor="statement-file">
          <input
            id="statement-file"
            ref={input}
            type="file"
            required
            accept=".xlsx,.csv"
            className="block text-sm text-gray-700"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              upload.reset();
            }}
          />
        </Field>
        <Button
          type="submit"
          variant="primary"
          disabled={!file || !firmId || upload.isPending}
        >
          {upload.isPending ? 'Uploading…' : 'Upload'}
        </Button>
      </div>
      {upload.data && (
        <p role="status" className="mt-3 text-sm text-gray-800">
          {uploadText(upload.data)}
        </p>
      )}
      {upload.isError && (
        <div className="mt-3">
          <ErrorText error={upload.error} fallback="Could not upload" />
        </div>
      )}
    </form>
  );
}
