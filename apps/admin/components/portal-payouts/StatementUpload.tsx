'use client';

import { useRef, useState, type DragEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PortalColumn } from '@/components/portal/ui';
import {
  lastUploadText,
  receiptText,
  refusedFiles,
  uploadError,
} from '@/lib/portal/statement-rules';
import { getLastUpload, uploadStatement } from './api';
import { PageHead } from './bits';

/**
 * 07 · Statement upload (Figma 1036:5253). The firm's part ends with the
 * receipt: rows, amounts and cases stay with ATLAES (handover v1.2 ch. 11),
 * and a file ATLAES cannot process is no error here.
 */

const ACCEPT =
  '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv';

function DropZone({
  onFiles,
  disabled,
  lastLine,
}: {
  onFiles: (files: File[]) => void;
  disabled: boolean;
  lastLine: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) onFiles(files);
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={`relative flex w-full flex-col items-center gap-2.5 rounded-[20px] px-10 py-12 text-center ${
        over ? 'bg-[#e7eef9]' : 'bg-[#f1f1f1]'
      }`}
    >
      {/* Figma: 1.5px #5e8cd9 border, dash 8/6, radius 20 */}
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      >
        <rect
          x="0.75"
          y="0.75"
          style={{ width: 'calc(100% - 1.5px)', height: 'calc(100% - 1.5px)' }}
          rx="20"
          fill="none"
          stroke="#5e8cd9"
          strokeWidth="1.5"
          strokeDasharray="8 6"
        />
      </svg>
      <span className="flex h-[52px] w-11 items-center justify-center rounded-lg border border-[#c6c6c6] bg-white">
        <span className="text-[9px] font-bold leading-none text-[#1f5f31]">
          XLSX
        </span>
      </span>
      <p className="text-[18px] font-bold leading-[1.3] text-[#181818]">
        Kontoauszug hier ablegen
      </p>
      <p className="text-[14px] leading-[1.5] text-[#8c8c8c]">
        XLSX oder CSV · Ein Kontoauszug pro Upload
      </p>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Datei auswählen"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="inline-flex h-11 items-center rounded-full border border-[#002691] bg-white px-[22px] text-[14px] font-bold leading-[1.4] text-[#002691] hover:bg-[#f3f6fc] disabled:border-[#c6c6c6] disabled:text-[#8c8c8c]"
      >
        Datei auswählen
      </button>
      {lastLine && (
        <p className="text-[12px] leading-[1.5] text-[#8c8c8c]">{lastLine}</p>
      )}
    </div>
  );
}

export function StatementUpload() {
  const qc = useQueryClient();
  const last = useQuery({
    queryKey: ['statement-last'],
    queryFn: getLastUpload,
  });
  const [refused, setRefused] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => uploadStatement(file),
    onSettled: () => qc.invalidateQueries({ queryKey: ['statement-last'] }),
  });
  const file = upload.variables;
  const failed =
    upload.isError && file ? uploadError(upload.error, file.name) : null;
  const receipt = upload.data ? receiptText(upload.data) : null;

  return (
    <PortalColumn>
      <PageHead title="Kontoeingänge" wide>
        Laden Sie hier den Kontoauszug des Treuhandkontos hoch.
      </PageHead>

      <DropZone
        disabled={upload.isPending}
        lastLine={last.data ? lastUploadText(last.data) : null}
        onFiles={(files) => {
          upload.reset();
          const problem = refusedFiles(files.map((f) => f.name));
          setRefused(problem);
          if (!problem) upload.mutate(files[0]);
        }}
      />
      {refused && (
        <p role="alert" className="-mt-4 text-[13px] text-[#b42318]">
          {refused}
        </p>
      )}
      {upload.isPending && (
        <p role="status" className="-mt-4 text-[13px] text-[#4b4f58]">
          Kontoauszug wird hochgeladen …
        </p>
      )}
      {failed && (
        <div role="alert" className="-mt-4 flex flex-col items-start gap-3">
          <p className="break-words text-[13px] text-[#b42318]">
            {failed.text}
          </p>
          {failed.retry && file && (
            <button
              type="button"
              onClick={() => upload.mutate(file)}
              className="inline-flex h-11 items-center rounded-full border border-[#002691] bg-white px-[22px] text-[14px] font-bold leading-[1.4] text-[#002691] hover:bg-[#f3f6fc]"
            >
              Erneut hochladen
            </button>
          )}
        </div>
      )}
      {receipt && (
        <div
          role="status"
          className="flex w-full flex-col gap-1 rounded-[20px] bg-[#dcecdf] p-7 text-[#1f5f31]"
        >
          <p className="text-[18px] font-bold leading-[1.3]">{receipt.title}</p>
          {receipt.text && (
            <p className="text-[14px] leading-[1.5]">{receipt.text}</p>
          )}
        </div>
      )}
    </PortalColumn>
  );
}
