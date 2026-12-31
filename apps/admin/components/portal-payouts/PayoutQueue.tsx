'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RetryButton } from '@/components/portal/reload-button';
import { LOAD_FAILED, portalError } from '@/lib/portal/errors';
import { fmtLongDate } from '@/lib/portal/format';
import {
  NOTHING_LATER,
  NOTHING_TODAY,
  groupText,
  markAfterCopy,
} from '@/lib/portal/transfers';
import {
  downloadPayoutCsv,
  getPayoutQueue,
  type QueueLine,
  type QueueRelease,
} from './api';
import { CapacityStrip } from './CapacityStrip';
import { Corrections } from './Corrections';
import { PayoutDocument, type OpenDocument } from './PayoutDocument';
import { RecordTransfer } from './RecordTransfer';
import { ReleaseBlock, type BlockActions } from './ReleaseBlock';
import { linkClass } from './bits';

const MARK_KEY = 'atlaes-portal-copied-transfer';

/** The mark is still there after a look at the bank or a reload. */
function useMarkedTransfer() {
  const [marked, setMarked] = useState<string | null>(null);
  useEffect(() => {
    try {
      setMarked(window.sessionStorage.getItem(MARK_KEY));
    } catch {
      // Storage switched off: the mark lasts as long as the page.
    }
  }, []);
  const onCopied = (lineId: string) => {
    setMarked((m) => markAfterCopy(m, lineId, true));
    try {
      window.sessionStorage.setItem(MARK_KEY, lineId);
    } catch {
      // see above
    }
  };
  return { marked, onCopied };
}

/** "Überweisungen" (launch handover ch. 11): only what is still open. */
export function PayoutQueue() {
  const q = useQuery({
    queryKey: ['payout-queue'],
    queryFn: getPayoutQueue,
    // The free amount changes with every recorded transfer and every day.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const { marked, onCopied } = useMarkedTransfer();
  const [recording, setRecording] = useState<{
    release: QueueRelease;
    line: QueueLine;
  } | null>(null);
  const [doc, setDoc] = useState<OpenDocument | null>(null);
  const [correcting, setCorrecting] = useState<{ day: string | null } | null>(
    null
  );
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(''), 8000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const view = q.data;
  const actions: BlockActions = {
    marked,
    onCopied,
    onRecord: (release, line) => {
      setNotice('');
      setRecording({ release, line });
    },
    onDocument: setDoc,
  };

  return (
    <div className="min-h-[calc(100vh-64px)] w-full bg-[#f5f7fb] px-4 pb-24 pt-8 sm:px-6">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h1 className="text-[28px] font-extrabold leading-[1.15] tracking-[-0.01em] text-[#181818]">
            Überweisungen
          </h1>
          {view && (
            <p className="text-[15px] text-[#4b4f58]">
              {fmtLongDate(view.today)}
            </p>
          )}
        </div>

        <div role="status">
          {notice && (
            <p className="rounded-xl bg-[#dcecdf] px-4 py-3 text-[14px] font-semibold text-[#1f5f31]">
              {notice}
            </p>
          )}
        </div>

        {q.isLoading && (
          <p className="text-[14px] text-[#6b6b6b]">Wird geladen …</p>
        )}
        {q.isError && (
          <div className="flex flex-col gap-2">
            <p role="alert" className="text-[14px] text-[#b42318]">
              {portalError(q.error, LOAD_FAILED)}
            </p>
            <RetryButton onRetry={() => q.refetch()} />
          </div>
        )}

        {view && (
          <>
            <CapacityStrip
              view={view}
              onSaved={setNotice}
              onCorrectDay={(day) => setCorrecting({ day })}
            />

            <section className="flex flex-col gap-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <h2 className="text-[18px] font-bold leading-[1.3] text-[#181818]">
                  Heute zu überweisen
                </h2>
                {view.due.transfers > 0 && (
                  <p className="text-[14px] text-[#4b4f58]">
                    {groupText(view.due)}
                  </p>
                )}
              </div>
              {view.due.transfers === 0 && (
                <p className="rounded-2xl border border-[#e1e5ee] bg-white px-5 py-6 text-[14px] text-[#4b4f58]">
                  {NOTHING_TODAY}
                </p>
              )}
              {[...view.due.releases, ...view.onHold].map((r) => (
                <ReleaseBlock
                  key={r.releaseId}
                  release={r}
                  view={view}
                  actions={actions}
                />
              ))}
            </section>

            {view.later.transfers === 0 ? (
              <section className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-2xl border border-[#e1e5ee] bg-white px-5 py-4">
                <h2 className="text-[16px] font-bold text-[#181818]">
                  Nächste Bankarbeitstage
                </h2>
                <p className="text-[14px] text-[#4b4f58]">{NOTHING_LATER}</p>
              </section>
            ) : (
              <details className="group">
                <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-2xl border border-[#e1e5ee] bg-white px-5 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]">
                  <h2 className="text-[16px] font-bold text-[#181818]">
                    <span
                      aria-hidden
                      className="mr-2 inline-block transition-transform group-open:rotate-90"
                    >
                      ›
                    </span>
                    Nächste Bankarbeitstage
                  </h2>
                  <span className="text-[14px] text-[#4b4f58]">
                    {groupText(view.later)}
                  </span>
                </summary>
                <div className="mt-3 flex flex-col gap-3">
                  {view.later.releases.map((r) => (
                    <ReleaseBlock
                      key={r.releaseId}
                      release={r}
                      view={view}
                      showDay
                      actions={actions}
                    />
                  ))}
                </div>
              </details>
            )}

            <div className="flex flex-wrap justify-end gap-x-6 gap-y-2">
              <button
                type="button"
                className={linkClass}
                onClick={() => setCorrecting({ day: null })}
              >
                Eintrag korrigieren
              </button>
              <ExportLink />
            </div>
          </>
        )}
      </div>

      {recording && view && (
        <RecordTransfer
          key={recording.line.id}
          release={recording.release}
          line={recording.line}
          today={view.today}
          onClose={() => setRecording(null)}
          onSaved={setNotice}
        />
      )}
      {doc && <PayoutDocument doc={doc} onClose={() => setDoc(null)} />}
      {correcting && view && (
        <Corrections
          day={correcting.day}
          today={view.today}
          onClose={() => setCorrecting(null)}
        />
      )}
    </div>
  );
}

function ExportLink() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={busy}
        className={linkClass}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await downloadPayoutCsv();
          } catch (e) {
            setError(
              portalError(
                e,
                'Der Export ist fehlgeschlagen. Bitte versuchen Sie es erneut.'
              )
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Wird erstellt …' : 'Als CSV exportieren'}
      </button>
      {error && (
        <span role="alert" className="text-[12px] text-[#b42318]">
          {error}
        </span>
      )}
    </span>
  );
}
