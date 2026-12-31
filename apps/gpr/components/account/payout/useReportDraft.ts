'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage, httpStatus } from '@/lib/account-api';
import payoutApi, {
  type PayoutState,
  type ReportDraft,
} from '@/lib/payout-api';
import { REPORT_COPY } from './copy';
import { rowsFromDraft, type UploadRow } from './report-uploads';
import { payoutKeys } from './usePayout';

const SAVE_DELAY_MS = 800;

/**
 * Draft of "Report a missing period or amount": the text is saved shortly
 * after typing and when leaving the screen; every file is uploaded on its
 * own, so one failed upload loses neither the text nor the other files.
 */
export function useReportDraft(
  decisionId: string | null,
  saved: ReportDraft | null
) {
  const qc = useQueryClient();
  const [description, setDescription] = useState(saved?.description ?? '');
  const [noEvidence, setNoEvidence] = useState(saved?.noEvidence ?? false);
  const [rows, setRows] = useState<UploadRow[]>(() => rowsFromDraft(saved));
  const [saveFailed, setSaveFailed] = useState(false);
  const text = useRef({ description, noEvidence });
  const dirty = useRef(false);
  const stopped = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counter = useRef(0);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!decisionId || !dirty.current || stopped.current) return;
    dirty.current = false;
    try {
      await payoutApi.saveReportDraft(decisionId, text.current);
      setSaveFailed(false);
    } catch {
      // Tried again with the next change; submitting sends the text anyway.
      dirty.current = true;
      setSaveFailed(true);
    }
  }, [decisionId]);

  const change = (next: Partial<typeof text.current>) => {
    text.current = { ...text.current, ...next };
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  // Leaving the screen (Back, Save & exit) keeps the last words.
  useEffect(() => () => void save(), [save]);

  // "Back to your decision" and returning finds the same draft.
  useEffect(() => {
    if (stopped.current) return;
    const files = rows.flatMap((r) =>
      r.status === 'uploaded' && r.id
        ? [{ id: r.id, name: r.name, size: r.size }]
        : []
    );
    const draft =
      description || noEvidence || files.length
        ? { description, noEvidence, files }
        : null;
    qc.setQueriesData<PayoutState>({ queryKey: payoutKeys.state() }, (s) =>
      s && s.decision?.id === decisionId && !s.decision.reviewOutcome
        ? { ...s, reportDraft: draft }
        : s
    );
  }, [qc, decisionId, description, noEvidence, rows]);

  const patch = (key: string, next: Partial<UploadRow>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...next } : r)));

  const upload = async (key: string, file: File) => {
    if (!decisionId) return;
    patch(key, { status: 'uploading', progress: 0, error: undefined });
    try {
      const f = await payoutApi.uploadReportFile(decisionId, file, (progress) =>
        patch(key, { progress })
      );
      // Finished after the client left the screen: it is on the server.
      if (left.current)
        void qc.invalidateQueries({ queryKey: payoutKeys.state() });
      patch(key, { status: 'uploaded', progress: 100, id: f.id });
      // A file replaces the "no evidence" statement.
      text.current = { ...text.current, noEvidence: false };
      setNoEvidence(false);
    } catch (e) {
      // Without an answer from the server the file can simply be retried.
      patch(key, {
        status: 'failed',
        error: httpStatus(e)
          ? apiErrorMessage(e, REPORT_COPY.uploadFailed)
          : REPORT_COPY.uploadFailed,
      });
    }
  };

  return {
    description,
    noEvidence,
    rows,
    saveFailed,
    hasUploaded: rows.some((r) => r.status === 'uploaded'),
    setDescription: (v: string) => {
      setDescription(v);
      change({ description: v });
    },
    setNoEvidence: (v: boolean) => {
      setNoEvidence(v);
      change({ noEvidence: v });
    },
    addFiles: (files: File[]) => {
      const added = files.map((file) => ({
        key: `new-${(counter.current += 1)}`,
        name: file.name,
        size: file.size,
        status: 'uploading' as const,
        progress: 0,
        file,
      }));
      if (!added.length) return;
      setRows((all) => all.concat(added));
      added.forEach((r) => void upload(r.key, r.file));
    },
    retry: (key: string) => {
      const row = rows.find((r) => r.key === key);
      if (row?.file) void upload(key, row.file);
    },
    remove: async (key: string) => {
      const row = rows.find((r) => r.key === key);
      if (row?.id && decisionId)
        await payoutApi.removeReportFile(decisionId, row.id);
      setRows((all) => all.filter((r) => r.key !== key));
    },
    /** Submitting sends the text itself; no late autosave after it. */
    stopSaving: () => {
      stopped.current = true;
      if (timer.current) clearTimeout(timer.current);
    },
    resumeSaving: () => {
      stopped.current = false;
    },
  };
}
