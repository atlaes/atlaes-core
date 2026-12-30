'use client';

import { useRef, useState, type DragEvent } from 'react';
import { PortalColumn } from '@/components/portal/ui';
import { PageHead } from '@/components/portal-payouts/bits';
import {
  batchLine,
  failedState,
  fileLine,
  receivedState,
  refusedFile,
  type UploadState,
} from '@/lib/portal/letter-receipt';
import { LETTER_ACCEPT, uploadLetter } from './api';

/**
 * Posteingang (launch handover ch. 11): the firm drops scanned DRV letters
 * and gets a receipt. Reading, matching and history stay with ATLAES. Only
 * the files of the current attempt are named, and only when the firm has
 * something to do or to know.
 */

const PARALLEL = 2;

interface Item {
  key: string;
  file: File;
  state: UploadState;
  retried: boolean;
}

function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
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
      className={`relative flex w-full flex-col items-center gap-2.5 rounded-[20px] px-5 py-12 text-center sm:px-10 ${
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
        <span className="text-[9px] font-bold leading-none text-[#b42318]">
          PDF
        </span>
      </span>
      <p className="text-[18px] font-bold leading-[1.3] text-[#181818]">
        Schreiben und Bescheide hier ablegen
      </p>
      <p className="text-[14px] leading-[1.5] text-[#8c8c8c]">
        PDF, JPG oder PNG · Max. 10 MB pro Datei · Mehrere Dateien möglich
      </p>
      <input
        ref={input}
        type="file"
        multiple
        accept={LETTER_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Dateien auswählen"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="inline-flex h-11 items-center rounded-full border border-[#002691] bg-white px-[22px] text-[14px] font-bold leading-[1.4] text-[#002691] hover:bg-[#f3f6fc]"
      >
        Dateien auswählen
      </button>
    </div>
  );
}

export function LetterUpload() {
  const [items, setItems] = useState<Item[]>([]);
  const queue = useRef<Item[]>([]);
  const running = useRef(0);

  const patch = (key: string, state: UploadState) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, state } : i)));

  const pump = () => {
    while (running.current < PARALLEL && queue.current.length) {
      const it = queue.current.shift()!;
      running.current += 1;
      patch(it.key, { kind: 'uploading' });
      uploadLetter(it.file)
        .then((r) => patch(it.key, receivedState(r, it.retried)))
        .catch((e) => patch(it.key, failedState(it.file.name, e)))
        .finally(() => {
          running.current -= 1;
          pump();
        });
    }
  };

  const addFiles = (files: File[]) => {
    const added = files.map(
      (file, i): Item => ({
        key: `${Date.now()}-${i}-${file.name}`,
        file,
        state: refusedFile(file) ?? { kind: 'waiting' },
        retried: false,
      })
    );
    // A new attempt replaces a finished one; a running one goes on.
    setItems((list) =>
      list.some(
        (i) => i.state.kind === 'waiting' || i.state.kind === 'uploading'
      )
        ? [...list, ...added]
        : added
    );
    queue.current.push(...added.filter((i) => i.state.kind === 'waiting'));
    pump();
  };

  const retry = (it: Item) => {
    const again: Item = { ...it, state: { kind: 'waiting' }, retried: true };
    setItems((list) => list.map((i) => (i.key === it.key ? again : i)));
    queue.current.push(again);
    pump();
  };

  const batch = batchLine(items.map((i) => i.state));
  const named = items.filter((i) => fileLine(i.state));

  return (
    <PortalColumn>
      <PageHead title="Posteingang" wide>
        Laden Sie hier Schreiben und Bescheide der Deutschen Rentenversicherung
        hoch. Bitte fassen Sie alle Seiten eines Dokuments in einer Datei
        zusammen.
      </PageHead>

      <DropZone onFiles={addFiles} />

      <div role="status" aria-live="polite" className="w-full empty:hidden">
        {batch && (
          <p
            className={`rounded-[20px] p-5 text-[14px] font-semibold leading-[1.5] sm:px-7 ${
              batch.tone === 'ok'
                ? 'bg-[#dcecdf] text-[#1f5f31]'
                : batch.tone === 'partial'
                  ? 'bg-[#fbefc7] text-[#6b4d00]'
                  : 'bg-[#f1f1f1] text-[#4b4f58]'
            }`}
          >
            {batch.text}
          </p>
        )}
      </div>

      {named.length > 0 && (
        <ul className="flex w-full flex-col rounded-[20px] border border-[#c6c6c6] bg-white px-5 py-2 sm:px-7">
          {named.map((it, i) => (
            <li
              key={it.key}
              className={`flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                i > 0 ? 'border-t border-[#f1f1f1]' : ''
              }`}
            >
              <div className="min-w-0 text-[14px] leading-[1.5]">
                {it.state.kind === 'repeat' && (
                  <p className="break-words font-semibold text-[#181818]">
                    {it.file.name}
                  </p>
                )}
                <p
                  role={it.state.kind === 'failed' ? 'alert' : undefined}
                  className={`break-words ${
                    it.state.kind === 'failed'
                      ? 'text-[#b42318]'
                      : 'text-[#4b4f58]'
                  }`}
                >
                  {fileLine(it.state)}
                </p>
              </div>
              {it.state.kind === 'failed' && it.state.retry && (
                <button
                  type="button"
                  onClick={() => retry(it)}
                  aria-label={`${it.file.name}: Erneut hochladen`}
                  className="inline-flex h-10 shrink-0 items-center self-start rounded-full border border-[#002691] bg-white px-5 text-[14px] font-bold text-[#002691] hover:bg-[#f3f6fc] sm:self-center"
                >
                  Erneut hochladen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </PortalColumn>
  );
}
